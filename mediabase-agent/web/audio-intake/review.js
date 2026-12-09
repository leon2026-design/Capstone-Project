 'use strict';
(function () {
  const normalize = value => String(value ?? '')
    .normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  const isrcValue = value => {
    const code = String(value ?? '').toUpperCase().replace(/[\s-]/g, '');
    return /^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(code) ? code : null;
  };

  function versionHint(value) {
    const suffix = /\(([^()]*)\)(?:\s*(?:\[[^\]]*\]|clean|explicit))*\s*$/iu
      .exec(String(value ?? ''))?.[1]?.trim();

    return suffix &&
      /\b(?:mix|remix|rerub|radio|edit|version|instrumental|acoustic|live|remaster(?:ed)?)\b/iu.test(suffix)
      ? suffix : null;
  }

  function versionEvidence(row) {
    const m = row.result?.metadata;
    const fileName = String(row.relativePath ?? '')
      .split('/').pop().replace(/\.(?:mp3|wav|wave)$/i, '');

    return [
      ['embedded version', m?.embeddedVersion],
      ['embedded title hint', versionHint(m?.title)],
      ['filename hint', versionHint(fileName)]
    ].filter(([, value]) => value);
  }

  function versionConflict(row) {
    return new Set(
      versionEvidence(row).map(([, value]) => normalize(value))
    ).size > 1;
  }

  function buildReview(rows) {
    const result = {
      advisoryOnly: true,
      possibleMatches: [],
      needsReview: [],
      missingInfo: []
    };

    const groups = new Map();
    const blocked = new Map();

    for (const row of rows) {
      const m = row.result?.metadata;
      const file = String(row.relativePath ?? 'Unknown file');
      const fields = ['artist', 'title', 'isrc'].filter(field => !String(m?.[field] ?? '').trim());

      if (fields.length) {
        result.missingInfo.push({
          code: 'METADATA_NOT_AVAILABLE',
          title: 'Information to check',
          files: [file],
          explanation: `Not available in the current read: ${fields.join(', ')}.`,
          action: 'Confirm these values from reviewed metadata or Brad; do not infer them from a filename alone.'
        });
      }

      if (versionConflict(row)) {
        result.needsReview.push({
          code: 'VERSION_NAME_CONFLICT',
          title: 'Version names disagree',
          files: [file],
          explanation: versionEvidence(row)
            .map(([source, value]) => `${source}: ${value}`).join(' | '),
          action: 'Confirm the intended mix before choosing or changing this file. Filename/title hints are not approved decisions.'
        });
      }

      const code = isrcValue(m?.isrc);
      if (code) {
        if (!groups.has(code)) groups.set(code, []);
        groups.get(code).push(row);
      }

      if (['BLOCKED', 'FAILED'].includes(row.result?.status)) {
        const reason = row.result?.reason || row.result?.status;
        const field = row.result?.roundtrip?.field;
        const key = `${reason}:${field || ''}`;
        if (!blocked.has(key)) {
          blocked.set(key, { reason, field, files: [] });
        }
        blocked.get(key).files.push(file);
      }
    }

    // A shared ISRC groups files for comparison. Conflicting tags or durations still need human review.
    for (const [isrc, group] of groups) {
      if (group.length < 2) continue;

      const problems = [];
      const first = group[0].result.metadata;

      for (const field of ['artist', 'title']) {
        if (group.some(row => !normalize(row.result.metadata[field]))) {
          problems.push(`${field} unavailable`);
        } else if (group.some(row =>
          normalize(row.result.metadata[field]) !== normalize(first[field])
        )) {
          problems.push(`different embedded ${field} values`);
        }
      }

      const versions = group.map(row => normalize(
        row.result.metadata.embeddedVersion ||
        versionHint(row.result.metadata.title)
      ));

      if (new Set(versions).size > 1) {
        problems.push('different or unconfirmed version names');
      }
      if (group.some(versionConflict)) problems.push('filename/tag version conflict');

      const durations = group.map(row => row.result.metadata.durationSeconds);

      if (durations.some(value =>
        typeof value !== 'number' || !Number.isFinite(value) || value <= 0
      )) {
        problems.push('duration unavailable');
      } else if (Math.max(...durations) - Math.min(...durations) > 2) {
        problems.push('durations differ by more than two seconds');
      }

      const formats = new Set(
        group.map(row => row.result.metadata.format)
      );

      if (!(formats.has('MP3') && formats.has('WAV'))) {
        problems.push('no MP3/WAV format pair');
      }

      const files = group.map(row => String(row.relativePath));

      if (problems.length) {
        result.needsReview.push({
          code: 'SHARED_ISRC_REQUIRES_REVIEW',
          title: 'Shared ISRC needs review',
          isrc,
          files,
          explanation: problems.join('; ') + '.',
          action: 'Check recording identity and mix with Brad. Do not merge, delete or copy identifiers automatically.'
        });
      } else {
        result.possibleMatches.push({
          code: 'POSSIBLE_FORMAT_PAIR',
          title: 'Possible MP3 / WAV copies of one recording',
          isrc,
          files,
          explanation: 'Embedded artist, title and available version hints agree; durations are within two seconds. The ISRC assignment and recording identity are not independently confirmed.',
          action: 'Review these files together, then choose the intended format. Existing blocked/failed results still apply.'
        });
      }
    }

    for (const item of blocked.values()) {
      result.needsReview.push({
        code: 'TECHNICAL_REVIEW_REQUIRED',
        title: 'Compatibility check needs attention',
        files: item.files,
        explanation: item.reason + (item.field ? ` (${item.field})` : '') + '.',
        action: item.reason === 'DUPLICATE_ID3_FRAME' && item.field === 'year'
          ? 'Inspect the year-related frames before changing anything. Matching year values may need a compatibility fix rather than a metadata correction.'
          : 'Review the reported tag/format limitation. A blocked check does not by itself mean the recording is damaged.'
      });
    }

    return result;
  }

  function render(container, rows) {
    if (!container) return;
    container.replaceChildren();

    const add = (parent, tag, value) => {
      const node = document.createElement(tag);
      node.textContent = value;
      parent.append(node);
      return node;
    };

    if (!rows.length) {
      add(container, 'p', 'Inspect selected audio to see review suggestions.');
      return;
    }

    const review = buildReview(rows);
    add(container, 'p',
      'Advisory findings for completed files. Nothing is merged, deleted, changed or approved.'
    );

    for (const [key, title] of [
      ['possibleMatches', 'Possible matching files'],
      ['needsReview', 'Needs review'],
      ['missingInfo', 'Missing or unreadable information']
    ]) {
      const section = document.createElement('div');
      section.className = 'review-group';
      add(section, 'h3', `${title} (${review[key].length})`);

      if (!review[key].length) {
        add(section, 'p', key === 'possibleMatches'
          ? 'No sufficiently supported MP3/WAV pairs identified.'
          : 'None identified in the current results.');
      }

      for (const item of review[key]) {
        const card = document.createElement('details');
        card.className = 'review-finding';

        add(card, 'summary',
          item.title +
          (item.isrc ? ` · ${item.isrc}` : '') +
          ` · ${item.files.length} file(s)`
        );

        add(card, 'p', item.explanation);
        add(card, 'p', 'Next: ' + item.action);

        const list = document.createElement('ul');
        item.files.forEach(file => add(list, 'li', file));
        card.append(list);
        section.append(card);
      }

      container.append(section);
    }
  }

  const api = { buildReview, versionHint, render };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.MediabaseAudioReview = api;
})();

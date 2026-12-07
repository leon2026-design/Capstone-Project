 'use strict';

const $ = id => document.getElementById(id);
const token = document.body.dataset.session;
const maxBytes = Number(document.body.dataset.maxBytes);
const MAX_FILES = 1000;
const MAX_TOTAL = 8 * 1024 ** 3;

let selected = [], rows = [];
let busy = false, selecting = false, stopping = false, ignored = 0;

const audio = name => /\.(mp3|wav|wave)$/i.test(name);

function controls() {
  $('folder').disabled = $('files').disabled = busy || selecting;
  $('inspect').disabled = busy || selecting || !selected.length;
  $('stop').disabled = !busy || stopping;
  $('json').disabled = $('csv').disabled = busy || !rows.length;
  window.AudioFormFlow?.refreshControls();
}

function render() {
  window.MediabaseAudioReview.render($('review-summary'), rows);
  $('rows').replaceChildren();

  for (const row of rows) {
    const tr = document.createElement('tr');
    const m = row.result?.metadata;
    const values = [row.relativePath, row.result?.status];

    for (const [index, value] of values.entries()) {
      const td = document.createElement('td');
      const text = document.createElement(index === 0 ? 'strong' : 'span');
      text.textContent = value ?? '—';

      if (index === 1) {
        text.className = 'status-chip';
        text.dataset.status = String(value || '');
      }

      td.append(text);

      if (index === 0) {
        const metadata = document.createElement('small');
        metadata.textContent = [
          m?.format, m?.artist, m?.title,
          m?.embeddedVersion || (
            m?.titleVersionHint ? m.titleVersionHint + ' (title hint)' : ''
          ),
          m?.isrc
        ].filter(Boolean).join(' · ') ||
          'Metadata unavailable — review findings';
        td.append(metadata);
      }

      tr.append(td);
    }

    const td = document.createElement('td');
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const pre = document.createElement('pre');
    const reason = row.result?.reason;
    const field = row.result?.roundtrip?.field;

    summary.textContent = reason
      ? reason + (field ? ' · ' + field : '')
      : 'Technical result';

    pre.textContent = JSON.stringify(row, null, 2);
    details.append(summary, pre);
    td.append(details);
    tr.append(td);
    $('rows').append(tr);
  }

  window.AudioFormFlow?.resultsChanged(rows);
  const count = status => rows.filter(r => r.result?.status === status).length;
  $('summary').textContent =
    `${rows.length} results · ${count('PASSED')} passed · ` +
    `${count('BLOCKED')} blocked · ${count('FAILED')} failed · ` +
    `${ignored} non-audio files ignored`;
}

async function choose(items, fromDrop = false) {
  if (busy || selecting) return;

  selecting = true;
  controls();
  $('selection-summary').textContent = 'Reading folder entries…';

  try {
    const next = [];
    let skipped = 0, seen = 0;

    const add = (file, relativePath) => {
      if (++seen > 10000) {
        throw Error('Folder contains over 10,000 entries. Select a smaller folder.');
      }
      if (!audio(relativePath)) {
        skipped++;
        return;
      }
      if (next.length >= MAX_FILES) {
        throw Error('More than 1,000 audio files selected. Select a smaller folder.');
      }
      next.push({ file, relativePath });
    };

    const visit = async (entry, prefix = '', depth = 0) => {
      if (depth > 30) {
        throw Error('Folder nesting exceeds 30 levels. Select a smaller folder.');
      }

      const relative = prefix + entry.name;
      if (entry.isFile) {
        add(
          await new Promise((done, fail) => entry.file(done, fail)),
          relative
        );
        return;
      }

      if (++seen > 10000) {
        throw Error('Folder contains over 10,000 entries. Select a smaller folder.');
      }

      const reader = entry.createReader();
      while (true) {
        const entries = await new Promise((done, fail) =>
          reader.readEntries(done, fail)
        );
        if (!entries.length) break;

        for (const child of entries) {
          await visit(child, relative + '/', depth + 1);
        }
      }
    };

    if (fromDrop) {
      for (const item of items) {
        const entry = item.webkitGetAsEntry?.();
        if (entry) {
          await visit(entry);
        } else {
          const file = item.getAsFile?.();
          if (file) add(file, file.name);
        }
      }
    } else {
      for (const file of items) {
        add(file, file.webkitRelativePath || file.name);
      }
    }

    next.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

    if (next.reduce((sum, item) => sum + item.file.size, 0) > MAX_TOTAL) {
      throw Error('Selection exceeds 8 GiB. Select a smaller folder.');
    }

    const names = new Set();
    for (const item of next) {
      if (names.has(item.relativePath)) {
        throw Error('Duplicate relative names. Choose one parent folder instead.');
      }
      names.add(item.relativePath);
    }

    selected = next;
    window.AudioFormFlow?.selectionChanged(next);
    ignored = skipped;
    rows = [];
    render();

    $('selection-summary').textContent =
      `${next.length} audio files selected; ${skipped} other files ignored. ` +
      'Click Inspect to begin.';

    $('progress').textContent = 'No inspection started.';
  } catch (error) {
    selected = [];
    $('selection-summary').textContent =
      error.message || 'Folder could not be read. Try Choose folder.';
  } finally {
    selecting = false;
    controls();
  }
}

$('folder').addEventListener('change', event =>
  choose(Array.from(event.target.files))
);

$('files').addEventListener('change', event =>
  choose(Array.from(event.target.files))
);

const drop = $('drop');

for (const name of ['dragenter', 'dragover']) {
  drop.addEventListener(name, event => {
    event.preventDefault();
    drop.classList.add('over');
  });
}

for (const name of ['dragleave', 'drop']) {
  drop.addEventListener(name, event => {
    event.preventDefault();
    drop.classList.remove('over');
  });
}

drop.addEventListener('drop', event => {
  const entries = Array.from(event.dataTransfer.items).map(item => {
    const entry = item.webkitGetAsEntry?.();
    const file = entry ? null : item.getAsFile?.();
    return {
      webkitGetAsEntry: () => entry,
      getAsFile: () => file
    };
  });

  choose(entries, true);
});

drop.addEventListener('keydown', event => {
  if ((event.key === 'Enter' || event.key === ' ') && !busy && !selecting) {
    event.preventDefault();
    $('folder').click();
  }
});

$('stop').addEventListener('click', () => {
  stopping = true;
  $('progress').textContent = 'Stopping after the current file finishes…';
  controls();
});

$('inspect').addEventListener('click', async () => {
  if (busy || selecting || !selected.length) return;

  busy = true;
  stopping = false;
  controls();

  const batch = selected;
  selected = [];

  for (const [index, item] of batch.entries()) {
    if (stopping) break;

    $('progress').textContent =
      `Inspecting ${index + 1} of ${batch.length}: ${item.relativePath}`;

    if (!item.file.size || item.file.size > maxBytes) {
      rows.push({
        relativePath: item.relativePath,
        result: {
          status: 'BLOCKED',
          reason: item.file.size ? 'FILE_SIZE_LIMIT' : 'EMPTY_FILE'
        }
      });
      render();
      continue;
    }

    try {
      const bytes = await item.file.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const sha256 = Array.from(
        new Uint8Array(digest),
        b => b.toString(16).padStart(2, '0')
      ).join('');

      const response = await fetch('/api/file', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Intake-Token': token,
          'X-Audio-Selection': encodeURIComponent(JSON.stringify({
            relativePath: item.relativePath,
            size: bytes.byteLength,
            sha256
          }))
        },
        body: bytes
      });

      const data = await response.json();

      rows.push(response.ok ? data : {
        relativePath: item.relativePath,
        result: {
          status: 'FAILED',
          reason: data.error || 'LOCAL_REQUEST_FAILED'
        }
      });
    } catch {
      rows.push({
        relativePath: item.relativePath,
        result: {
          status: 'FAILED',
          reason: 'LOCAL_CONNECTION_OR_FILE_READ_FAILED'
        }
      });
    }

    render();
  }

  $('progress').textContent =
    `${stopping ? 'Stopped' : 'Complete'}: ` +
    `${rows.length} of ${batch.length} files reported. ` +
    'Download results before closing this page.';

  busy = false;
  controls();
});

function report() {
  return {
    schemaVersion: 1,
    mode: 'LOCAL_REAL_AUDIO_COMPATIBILITY',
    generatedAt: new Date().toISOString(),
    actualApiCalls: 0,
    productionSubmissions: 0,
    formPreview: window.AudioFormFlow?.report() ?? null,
    sourceAccess: 'BROWSER_READ_ONLY',
    originalDiskFilesRehashed: false,
    note: 'Technical tests of temporary uploaded copies, not metadata approval or submission readiness. Original disk files were not opened for writing. Downloaded reports contain metadata.',
    reviewSummary: window.MediabaseAudioReview.buildReview(rows), rows };
}

function csvCell(value) {
  let s = String(value ?? '');
  if (/^[=+@\-\t\r\n]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}

function download(contents, type, extension) {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download =
    'mediabase-audio-intake-' +
    new Date().toISOString().replaceAll(':', '-') +
    '.' + extension;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('json').addEventListener('click', () =>
  download(JSON.stringify(report(), null, 2), 'application/json', 'json')
);

$('csv').addEventListener('click', () => {
  const data = [[
    'relativeFile', 'format', 'artist', 'title', 'embeddedVersion',
    'titleVersionHint', 'isrc', 'missing', 'status', 'reason',
    'field', 'selectedBytesSha256'
  ], ...rows.map(r => {
    const m = r.result?.metadata;
    return [
      r.relativePath, m?.format, m?.artist, m?.title,
      m?.embeddedVersion, m?.titleVersionHint, m?.isrc,
      m?.missing?.join('; '), r.result?.status, r.result?.reason,
      r.result?.roundtrip?.field, r.selectedBytesSha256
    ];
  })];

  download(
    data.map(row => row.map(csvCell).join(',')).join('\r\n'),
    'text/csv;charset=utf-8',
    'csv'
  );
});




// Keep the console return marker and history entry intact when skipping the sidebar.
document.querySelector('.skip-link').addEventListener('click', event => {
  event.preventDefault();
  const back = $('back-to-console');
  (back.getClientRects().length ? back : $('main-content')).focus();
});

function setMenu(open) {
  $('mos-menu').setAttribute('aria-expanded', String(open));
  $('navigation').classList.toggle('open', open);
}
$('mos-menu').onclick = () => setMenu($('mos-menu').getAttribute('aria-expanded') !== 'true');
$('mos-audio-nav').addEventListener('click', () => setMenu(false));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('navigation').classList.contains('open')) {
    setMenu(false);
    $('mos-menu').focus();
  }
});

// Accept only a bare MOS deployment or the loopback preview. Never follow
// arbitrary URLs, query parameters or credentials supplied in the fragment.
function consoleTarget() {
  if (!location.hash.startsWith('#from-console?')) return null;
  const value = new URLSearchParams(location.hash.split('?')[1]).get('console');
  if (value === 'http://127.0.0.1:4319/') return new URL(value);
  if (!/^https:\/\/script\.google\.com\/(?:a\/macros\/[a-z0-9.-]+|macros)\/s\/[a-zA-Z0-9_-]+\/(?:dev|exec)$/.test(value)) return null;
  return new URL(value);
}

function returnToConsole(view) {
  setMenu(false);
  const status = $('navigation-status');
  if (busy || selecting) {
    status.textContent = 'Finish inspection, or stop after the current file, before returning.';
    return;
  }
  const target = consoleTarget();
  const legacy = location.hash === '#from-console' && history.length >= 2;
  if (!target && !legacy) {
    status.textContent = 'To use this navigation, open Mediabase from the MOS console in the same tab.';
    return;
  }
  if ((rows.length || selected.length) && !window.confirm(
    'Return to the console? Download any results you want to keep first. This page does not save results permanently.'
  )) return;

  if (!target) return history.back();
  if (view !== 'overview') target.searchParams.set('workflow', view);
  location.assign(target.href);
}

$('back-to-console').onclick = () => returnToConsole('overview');
for (const button of document.querySelectorAll('[data-console-view]')) {
  // Older consoles only supply browser history, without a deployment URL.
  button.hidden = !consoleTarget() && button.dataset.consoleView !== 'overview';
  button.onclick = () => returnToConsole(button.dataset.consoleView);
}

const releaseHistory = $('release-history');
const releaseStatuses = {
  CONFIRMED: 'Confirmed by operator',
  REJECTED: 'Rejected by Mediabase',
  NOT_SENT: 'Closed without sending'
};

async function updateReleaseHistory(decision) {
  const refresh = $('refresh-releases');
  if (!releaseHistory.open || refresh.disabled) return;
  refresh.disabled = true;
  const status = $('release-history-status');
  const entries = $('release-history-entries');
  try {
    const headers = {'X-Intake-Token': token};
    const options = decision
      ? {method: 'POST', headers: {...headers, 'Content-Type': 'application/json'}, body: JSON.stringify(decision)}
      : {headers};
    const response = await fetch('/api/release-history', options);
    if (!response.ok) throw Error('Request failed');
    const history = await response.json();
    entries.replaceChildren();
    status.textContent = history.entries.length ? '' : 'No live release history yet.';
    for (const entry of history.entries) renderReleaseEntry(entries, entry);
  } catch {
    status.textContent = 'Could not confirm the history update. Refresh and check Mediabase.';
  } finally {
    refresh.disabled = false;
  }
}

function renderReleaseEntry(parent, entry) {
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  const status = releaseStatuses[entry.outcome] ||
    (entry.submittedAt ? 'Upload attempted · outcome unknown' : 'Form opened · outcome unconfirmed');
  summary.textContent = [entry.title, entry.artist, status].filter(Boolean).join(' · ');
  details.append(summary);
  const time = document.createElement('p');
  time.textContent = entry.fileName + ' · ' + (entry.submittedAt ? 'Upload attempted ' : 'Form opened ') +
    new Date(entry.submittedAt || entry.openedAt).toLocaleString();
  details.append(time);
  const form = document.createElement('form');
  const outcomeLabel = document.createElement('label');
  outcomeLabel.textContent = 'Outcome after checking Mediabase ';
  const outcome = document.createElement('select');
  const choices = Object.entries(releaseStatuses).filter(([value]) => !entry.submittedAt || value !== 'NOT_SENT');
  for (const [value, text] of [['', 'Choose outcome'], ...choices]) outcome.add(new Option(text, value));
  outcome.value = entry.outcome || '';
  outcome.required = true;
  outcomeLabel.append(outcome);
  const receiptLabel = document.createElement('label');
  receiptLabel.textContent = 'Confirmation reference (optional) ';
  const receipt = document.createElement('input');
  receipt.value = entry.confirmation || '';
  receipt.maxLength = 240;
  receiptLabel.append(receipt);
  const save = document.createElement('button');
  save.textContent = 'Save outcome';
  form.append(outcomeLabel, receiptLabel, save);
  form.addEventListener('submit', event => {
    event.preventDefault();
    updateReleaseHistory({id: entry.id, outcome: outcome.value, confirmation: receipt.value});
  });
  details.append(form);
  parent.append(details);
}

releaseHistory.addEventListener('toggle', () => updateReleaseHistory());
$('refresh-releases').onclick = () => updateReleaseHistory();
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !$('release-history-entries').querySelector('details[open]')) updateReleaseHistory();
});

window.AudioFormFlow.connect({
  isBusy: () => busy || selecting,
  setBusy: value => { busy = value; controls(); },
  token
});

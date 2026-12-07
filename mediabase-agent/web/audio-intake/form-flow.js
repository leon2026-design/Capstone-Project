'use strict';
(function () {
  const declarations = [
    ['generativeAiAudioDeclaration', 'Does this recording contain generative AI audio?'],
    ['independentLabelDeclaration', 'Is this an independent label release?'],
    ['christmasHanukkahDeclaration', 'Is this a Christmas / Hanukkah recording?'],
    ['canadianContentDeclaration', 'Does this meet Canadian content requirements?']
  ];
  const labels = [
    ['submitterName', 'Submitter name', true], ['email', 'Submitter email', true],
    ['company', 'Company'], ['phone', 'Phone'], ['reviewerName', 'Reviewed by', true],
    ['artist', 'Exact artist', true], ['featuredArtist', 'Featured artist'],
    ['title', 'Exact title', true], ['version', 'Version / mix'], ['isrc', 'ISRC'],
    ['label', 'Label'], ['officialReleaseDate', 'Official release date (mm/dd/yyyy)', true],
    ['albumTitle', 'Album title'], ['albumUPC', 'Album UPC'],
    ['albumReleaseDate', 'Album release date (mm/dd/yyyy)'], ['artistWebsite', 'Artist website'],
    ['comments', 'Comments'], ['hideUntil', 'Hide until']
  ];

  let config, files = new Map(), active = null, prepared = null;
  let common = {}, form, panel, message, frame, prepare, missingIsrc, approvals;
  let livePanel, liveConfirm, liveButton, nativeButton, inspected = [];
  const dates = new Map();
  const profileKey = 'mos.mediabase.submitter-profile.v1';
  const commonFields = ['submitterName', 'email', 'company', 'phone', 'reviewerName'];
  let savedProfile = null;
  const get = name => form.elements.namedItem(name);

  function connectSubmitterProfile() {
    const setup = document.getElementById('submitter-profile');
    const status = document.getElementById('submitter-profile-status');
    const fields = [...commonFields, 'label'].map(name => setup.elements.namedItem(name));
    try {
      const stored = JSON.parse(localStorage.getItem(profileKey));
      if (stored && typeof stored === 'object') {
        savedProfile = {};
        for (const input of fields) {
          const value = stored[input.name];
          if (typeof value === 'string' && value.length <= input.maxLength) {
            input.value = savedProfile[input.name] = value;
          }
        }
      }
    } catch {
      status.textContent = 'Saved defaults could not be loaded. You can enter them again.';
    }

    setup.addEventListener('submit', event => {
      event.preventDefault();
      const profile = Object.fromEntries(fields.map(input => [input.name, input.value.trim()]));
      try {
        localStorage.setItem(profileKey, JSON.stringify(profile));
        savedProfile = profile;
        status.textContent = 'Defaults saved for the next recording you open.';
      } catch {
        status.textContent = 'This browser could not save your defaults.';
      }
    });
    document.getElementById('clear-submitter').addEventListener('click', () => {
      try {
        localStorage.removeItem(profileKey);
        savedProfile = null;
        common = {};
        setup.reset();
        status.textContent = 'Saved defaults cleared.';
      } catch {
        status.textContent = 'This browser could not clear your defaults.';
      }
    });
  }

  function add(parent, tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
  }

  function resetPreview() {
    prepared = null;
    document.getElementById('verification-summary')?.remove();
    if (document.body.dataset.screen === 'prepared') setScreen('review');
    if (livePanel) livePanel.hidden = true;
    if (liveConfirm) liveConfirm.checked = false;
    if (frame) {
      frame.hidden = true;
      frame.src = 'about:blank';
    }
    const heading = document.getElementById('prepared-heading');
    if (heading) heading.hidden = true;
  }

  function selectionChanged(next) {
    dates.clear();
    inspected = [];
    files = new Map(next.map(item => [item.relativePath, item.file]));
    active = null;
    resetPreview();
    if (panel) panel.hidden = true;
    setScreen('intake');
  }

  function refreshControls() {
    if (!config) return;
    const busy = config.isBusy();

    for (const button of document.querySelectorAll('[data-review-audio]')) {
      button.disabled = busy;
    }
    if (!form) return;

    for (const input of form.elements) input.disabled = busy;

    const absent = !get('isrc').value.trim();
    missingIsrc.hidden = !absent;
    get('confirmMissingIsrc').required = absent;
    if (!absent) get('confirmMissingIsrc').checked = false;
    prepare.disabled = busy || active?.result?.status !== 'PASSED';
    if (liveConfirm) liveConfirm.disabled = busy;
    if (liveButton) liveButton.disabled = busy || !prepared || !liveConfirm.checked;
    if (nativeButton) nativeButton.disabled = liveButton.disabled;
  }

  function resultsChanged(rows) {
    inspected = rows;
    if (!config) return;
    const tableRows = document.querySelectorAll('#rows > tr');
    rows.forEach((row, index) => {
      const cell = add(tableRows[index], 'td');
      const button = add(cell, 'button',
        row.result?.status === 'PASSED' ? 'Review & fill form' : 'Review issues');
      button.type = 'button';
      button.dataset.reviewAudio = row.relativePath;
      button.addEventListener('click', () => openReview(row));
    });
    refreshControls();
  }

  function checkbox(parent, name, text) {
    const label = add(parent, 'label');
    const input = add(label, 'input');
    input.type = 'checkbox';
    input.name = name;
    input.required = true;
    label.append(document.createTextNode(' ' + text));
    return label;
  }

  function setScreen(screen) {
    document.body.dataset.screen = screen;
    const title = document.getElementById('form-workflow-title');

    if (title) {
      title.textContent = screen === 'prepared'
        ? 'Prepared form' : 'Review recording';
    }

    const target = screen === 'intake'
      ? document.querySelector('h1') : title;

    if (target) {
      target.tabIndex = -1;
      target.focus();
    }

    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function layoutReview() {
    const core = document.createElement('div');
    core.className = 'review-fields';
    const inputs = form.querySelector('.review-fields');

    const groups = [
      ['Recording details', [
        'artist', 'title', 'version', 'isrc', 'officialReleaseDate'
      ]],
      ['Submitter details', [
        'submitterName', 'email', 'company', 'phone', 'reviewerName', 'label'
      ]],
      ['Additional metadata', [
        'featuredArtist', 'albumTitle', 'albumUPC', 'albumReleaseDate',
        'artistWebsite', 'comments', 'hideUntil'
      ]]
    ];

    for (const [title, names] of groups) {
      const group = add(core, 'section');
      group.className = 'review-card';
      add(group, 'h3', title);

      const grid = add(group, 'div');
      grid.className = 'review-fields';

      for (const name of names) {
        grid.append(get(name).parentElement);
      }
    }

    inputs.replaceWith(core);
  }

  function preparedSummary() {
    document.getElementById('verification-summary')?.remove();

    const summary = document.createElement('section');
    summary.id = 'verification-summary';
    add(summary, 'h3', 'Verification summary');
    const list = add(summary, 'dl');

    for (const [label, value] of [
      ['Reviewed artist', get('artist').value],
      ['Exact title', get('title').value],
      ['Version / mix', get('version').value],
      ['ISRC', get('isrc').value],
      ['Official release date', get('officialReleaseDate').value],
      ['Selected file', active.relativePath],
      ['File verification',
        'Local form and attached audio hash independently checked']
    ]) {
      add(list, 'dt', label);
      add(list, 'dd', value || 'Not provided');
    }

    panel.insertBefore(
      summary, document.getElementById('prepared-heading')
    );
    setScreen('prepared');
  }

  function openReview(row) {
    if (config.isBusy()) return;
    active = row;
    resetPreview();
    panel.replaceChildren();
    panel.hidden = false;
    setScreen('review');

    const back = add(panel, 'button', 'Return to audio intake');
    back.type = 'button';
    back.className = 'back-to-intake';
    back.addEventListener('click', () => {
      if (!config.isBusy()) setScreen('intake');
    });

    const edit = add(panel, 'button', 'Back to recording');
    edit.type = 'button';
    edit.className = 'back-to-recording';
    edit.addEventListener('click', () => {
      if (!config.isBusy()) setScreen('review');
    });

    const m = row.result?.metadata || {};
    const heading = add(panel, 'h2', 'Review recording');
    heading.id = 'form-workflow-title';
    heading.tabIndex = -1;
    heading.focus();
    add(panel, 'p', row.relativePath).className = 'selected-file-name';
    if (m.year) add(panel, 'p', 'Recording year from tags: ' + m.year);
    add(panel, 'p',
      'Values read from tags are starting points, not confirmed facts. Review the exact recording and version. Choose a local preview or continue to the official Mediabase site.');

    form = add(panel, 'form');
    form.id = 'audio-review';
    form.addEventListener('submit', event => event.preventDefault());
    const inputs = add(form, 'div');
    inputs.className = 'review-fields';

    const initial = {
      ...(savedProfile || common),
      artist: m.artist || '',
      title: m.title || '',
      version: m.embeddedVersion || m.titleVersionHint || '',
      isrc: m.isrc || '',
      albumTitle: m.album || '',
      officialReleaseDate: dates.get(row.relativePath) ?? m.releaseDate ?? ''
    };

    for (const [name, text, required] of labels) {
      const label = add(inputs, 'label', text + (required ? ' *' : ''));
      const input = add(label, name === 'comments' ? 'textarea' : 'input');
      input.name = name;
      input.maxLength = 1500;
      input.required = Boolean(required);
      if (name === 'email') input.type = 'email';
      if (name === 'officialReleaseDate') input.type = 'date';
      input.value = initial[name] || '';

      if (['artist', 'title', 'version', 'isrc', 'albumTitle', 'officialReleaseDate'].includes(name)) {
        add(label, 'small', input.value
          ? name === 'version' && !m.embeddedVersion
            ? 'Title hint — confirm this mix.'
            : name === 'officialReleaseDate' ? 'Confirm the release date for this recording.' : 'Read from embedded metadata — needs review.'
          : 'Not available from tags — enter a reviewed value if known.');
      }
    }

    layoutReview();

    if (inspected.length > 1) {
      const group = add(form, 'details');
      add(group, 'summary', 'Apply release date to album tracks');
      const members = inspected.filter(item => item.result?.status === 'PASSED').map(item => {
        const label = add(group, 'label');
        const check = add(label, 'input');
        check.type = 'checkbox';
        check.checked = item === row || Boolean(m.album && item.result.metadata?.album === m.album);
        label.append(document.createTextNode(item.relativePath));
        return {check, item};
      });
      const apply = add(group, 'button', 'Apply date to checked tracks');
      apply.type = 'button';
      apply.onclick = () => {
        const input = get('officialReleaseDate');
        if (!input.reportValidity()) return;
        const selected = members.filter(member => member.check.checked);
        for (const {item} of selected) dates.set(item.relativePath, input.value);
        message.textContent = 'Release date applied to ' + selected.length + ' tracks. Review each recording before preparing its form.';
      };
    }
    const choices = add(form, 'fieldset');
    add(choices, 'legend', 'Recording declarations — choose explicitly');

    for (const [name, text] of declarations) {
      const label = add(choices, 'label', text);
      const select = add(label, 'select');
      select.name = name;
      select.required = true;
      for (const [value, text] of [['', 'Choose…'], ['yes', 'Yes'], ['no', 'No']]) {
        const option = add(select, 'option', text);
        option.value = value;
      }
    }

    approvals = add(form, 'fieldset');
    add(approvals, 'legend', 'Confirm recording for review');
    missingIsrc = checkbox(approvals, 'confirmMissingIsrc',
      'I reviewed this recording and confirm its ISRC is unavailable.');
    checkbox(approvals, 'confirmMetadata',
      'I reviewed the metadata and declarations shown above for this recording.');
    checkbox(approvals, 'confirmAudio',
      'I confirm this exact audio file is the intended recording and version, and I reviewed any reported filename/tag differences.');

    const release = add(form, 'button', 'Continue to live Mediabase submission');
    release.type = 'button';
    release.addEventListener('click', () => prepareForm(true));
    prepare = add(form, 'button', 'Preview locally');
    prepare.type = 'button';
    prepare.id = 'prepare-form';
    prepare.addEventListener('click', () => prepareForm(false));

    message = add(panel, 'p');
    message.id = 'form-workflow-status';
    message.setAttribute('role', 'status');
    if (row.result?.status !== 'PASSED') {
      message.textContent = 'Audio preparation is blocked: ' +
        (row.result?.reason || row.result?.status) +
        '. Resolve the reported compatibility issue and inspect again before attaching this file.';
    }

    const previewHeading = add(panel, 'h2',
      '3. Automatically filled local form — submission disabled');
    previewHeading.id = 'prepared-heading';
    previewHeading.hidden = true;

    frame = add(panel, 'iframe');
    frame.id = 'prepared-form';
    frame.title = 'Prepared local Mediabase form';
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.hidden = true;

    livePanel = add(panel, 'section');
    livePanel.id = 'live-preview-options';
    livePanel.hidden = true;
    add(livePanel, 'h3', 'Optional: preview the actual Mediabase form');
    panel.insertBefore(livePanel, previewHeading);
    add(livePanel, 'p', 'Opens a locked browser window with the reviewed text, declarations, and audio selected in the actual Mediabase form. No audio is transferred to Mediabase. The window closes after 10 minutes or when this server stops.');
    const liveLabel = add(livePanel, 'label');
    liveConfirm = add(liveLabel, 'input');
    liveConfirm.type = 'checkbox';
    liveConfirm.id = 'confirm-live-preview';
    liveLabel.append(document.createTextNode(' Attach this exact reviewed recording in the live form for preview only.'));
    liveButton = add(livePanel, 'button', 'Preview on live Mediabase with audio');
    liveButton.type = 'button';
    liveButton.id = 'open-live-preview';
    liveButton.disabled = true;
    liveConfirm.addEventListener('change', refreshControls);
    liveButton.addEventListener('click', () => openLivePreview(false));
    nativeButton = add(livePanel, 'button', 'Fill original form on Mediabase');
    nativeButton.type = 'button';
    nativeButton.addEventListener('click', () => openLivePreview(true));

    form.addEventListener('input', event => {
      if (event.target.name === 'officialReleaseDate') dates.set(row.relativePath, event.target.value);
      resetPreview();
      if (!['confirmMetadata', 'confirmAudio', 'confirmMissingIsrc'].includes(event.target.name)) {
        get('confirmMetadata').checked = false;
        get('confirmAudio').checked = false;
      }
      if (!savedProfile) for (const name of commonFields) common[name] = get(name).value;
      refreshControls();
    });

    refreshControls();
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function hash(file) {
    const bytes = await file.arrayBuffer();
    return Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      b => b.toString(16).padStart(2, '0')
    ).join('');
  }

  async function readActualForm(doc) {
    const form = doc.getElementById('mediabase-form');
    const text = {}, radios = {}, fileInputs = [];

    for (const input of form.elements) {
      if (input.tagName === 'INPUT' && input.type === 'radio') {
        if (!(input.name in radios)) radios[input.name] = null;
        if (input.checked) radios[input.name] = input.value;
      } else if (input.tagName === 'INPUT' && input.type === 'file') {
        const files = [];
        for (const file of input.files) {
          files.push({
            name: file.name, size: file.size,
            type: file.type, sha256: await hash(file)
          });
        }
        fileInputs.push({ name: input.name, multiple: input.multiple, files });
      } else if (['INPUT', 'TEXTAREA'].includes(input.tagName) && input.name) {
        text[input.name] = input.value;
      }
    }

    return {
      text, radios, fileInputs,
      submitClickCount: doc.getElementById('submit').dataset.clickCount,
      formSubmitCount: form.dataset.submitCount
    };
  }

  async function prepareForm(liveRelease = false) {
    if (config.isBusy() || active?.result?.status !== 'PASSED' ||
        !form.reportValidity()) return;

    const file = files.get(active.relativePath);
    if (!file) {
      message.textContent = 'Select and inspect this file again before preparing.';
      return;
    }

    const fields = {};
    for (const [name] of labels) {
      if (name !== 'reviewerName') fields[name] = get(name).value.trim();
    }
    for (const [name] of declarations) fields[name] = get(name).value;
    const [year, month, day] = fields.officialReleaseDate.split('-');
    fields.officialReleaseDate = month + '/' + day + '/' + year;

    if (liveRelease && !window.confirm(`Open the official Mediabase submission form with “${file.name}” and these reviewed details? Select Submit on Mediabase to send the release.`)) return;
    const review = {
      fields,
      reviewerName: get('reviewerName').value.trim(),
      confirmMetadata: get('confirmMetadata').checked,
      confirmAudio: get('confirmAudio').checked,
      confirmMissingIsrc: get('confirmMissingIsrc').checked
    };

    resetPreview();
    config.setBusy(true);
    message.textContent = 'Rechecking the selected audio and preparing the local form…';

    try {
      if (await hash(file) !== active.selectedBytesSha256) {
        throw Error('The selected audio changed. Inspect it again.');
      }

      const encoded = encodeURIComponent(JSON.stringify(review));
      if (encoded.length > 32768) {
        throw Error('Review text is too large. Shorten comments before preparing.');
      }

      const response = await fetch('/api/prepare-form', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Intake-Token': config.token,
          'X-Audio-Selection': encodeURIComponent(JSON.stringify({
            relativePath: active.relativePath,
            size: file.size,
            sha256: active.selectedBytesSha256
          })),
          'X-Audio-Review': encoded
        },
        body: file
      });

      const result = await response.json();
      if (!response.ok || result.status !== 'FORM_PREVIEW_PREPARED') {
        throw Error('Preparation blocked: ' +
          (result.reason || result.error || 'LOCAL_PREPARATION_FAILED') +
          (result.field ? ' (' + result.field + ')' : ''));
      }

      await new Promise((done, fail) => {
        const timer = setTimeout(() => fail(Error('Local form could not load.')), 15000);
        frame.onload = () => { clearTimeout(timer); done(); };
        frame.onerror = () => {
          clearTimeout(timer);
          fail(Error('Local form could not load.'));
        };
        frame.src = '/form-preview';
      });

      const doc = frame.contentDocument;
      window.MediabaseFormFields.applyMediabaseFields.call(
        { document: doc }, result.plan
      );
      doc.getElementById('submission-id').value = result.previewId;

      const attachment = new DataTransfer();
      attachment.items.add(new File([file], result.plan.upload.fileName, {
        type: file.type || 'application/octet-stream'
      }));
      doc.getElementById('audio-file').files = attachment.files;

      for (const element of doc.querySelectorAll('input, textarea, select, button')) {
        element.disabled = true;
      }

      const observed = await readActualForm(doc);
      const verification = await fetch('/api/verify-form', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Intake-Token': config.token
        },
        body: JSON.stringify({ previewId: result.previewId, observed })
      });

      const check = await verification.json();
      if (!verification.ok || check.verified !== true) {
        throw Error('Form verification failed. Return to review and prepare again.');
      }

      prepared = { ...result, verification: check };
      preparedSummary();
      livePanel.hidden = false;
      frame.hidden = false;
      document.getElementById('prepared-heading').hidden = false;
      message.textContent =
        'Local form filled and independently checked, including the attached audio hash. Nothing submitted. Audio tags are unchanged; production readiness is not approved.';
      document.getElementById('form-workflow-title').focus();
      window.scrollTo({ top: 0, behavior: 'instant' });
      if (liveRelease) {
        config.setBusy(false);
        await openLivePreview(true, true);
      }
    } catch (error) {
      resetPreview();
      message.textContent = error.message || 'Local preparation failed.';
    } finally {
      config.setBusy(false);
    }
  }

  async function openLivePreview(nativeLayout, liveRelease = false) {
    if (config.isBusy() || !prepared || (!liveRelease && !liveConfirm.checked)) return;
    const snapshot = prepared;
    const file = files.get(active?.relativePath);
    if (!file) {
      message.textContent = 'Select and inspect this file again before opening the live preview.';
      return;
    }
    config.setBusy(true);
    message.textContent = 'Filling the public form and verifying the attached audio…';
    try {
      const response = await fetch(liveRelease ? '/api/live-release' : '/api/live-form-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Intake-Token': config.token,
          'X-Live-Preview-Id': snapshot.previewId, 'X-Confirm-Audio-Preview': 'true',
          'X-Confirm-Live-Release': String(liveRelease), 'X-Mediabase-Layout': nativeLayout ? 'original' : 'preview' },
        body: file
      });
      const result = await response.json();
      if (!response.ok || result.status !== (liveRelease ? 'LIVE_FORM_READY_FOR_OPERATOR' : 'LIVE_AUDIO_PREVIEW_VERIFIED') || result.audioHashVerified !== true) {
        throw Error(result.error === 'LIVE_PREVIEW_DISABLED'
          ? 'Live preview is off. Restart the server with MEDIABASE_LIVE_FORM_PREVIEW=true npm run audio:intake.'
          : 'Live preview stopped: ' + (result.error || 'LIVE_PREVIEW_FAILED'));
      }
      if (nativeLayout && result.layout !== 'original') throw Error('Restart MOS Audio Intake to use the original Mediabase layout.');
      if (liveRelease) {
        message.textContent = 'Live form opened with the verified recording. Check the fields and click Submit on Mediabase. Check its confirmation before trying again.';
        return;
      }
      prepared.livePreview = result;
      message.textContent = 'Actual Mediabase form opened. Verified ' + result.textFieldsChecked +
        ' text fields, ' + result.radioGroupsChecked + ' declarations and options, and the attached audio file. No file was sent to Mediabase.';
    } catch (error) {
      message.textContent = error.message || 'Live preview could not open.';
    } finally {
      liveConfirm.checked = false;
      config.setBusy(false);
    }
  }

  function connect(options) {
    config = options;
    panel = document.getElementById('form-workflow');
    connectSubmitterProfile();
    document.body.dataset.screen = 'intake';
    document.getElementById('mos-audio-nav').addEventListener('click', () => {
      if (!config.isBusy()) setScreen('intake');
    });
  }

  window.AudioFormFlow = {
    connect, selectionChanged, resultsChanged, refreshControls,
    report: () => prepared
  };
})();

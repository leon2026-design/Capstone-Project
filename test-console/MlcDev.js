const MOS_MLC_DEMO_BINDING = 'MOS_MLC_DEV_SHEET';
const MOS_MLC_DEMO_NAME = 'MOS DEV MLC Works - Fictional Test Data';
const MOS_MLC_TABS = {
  Works: ['Work ID', 'Primary title', 'Lookup decision', 'MLC Song Code', 'ISWC', 'Approved for test export'],
  'Writers & Shares': ['Work ID', 'Writer last name', 'Writer first name', 'Writer IPI', 'Role', 'Publisher', 'Publisher IPI', 'Controlled share'],
  Recordings: ['Work ID', 'Recording title', 'Recording artist', 'ISRC', 'Label', 'Primary']
};
const MOS_MLC_EXPORT_HEADER = [
  'PRIMARY TITLE *', 'MLC SONG CODE', 'MEMBERS SONG ID', 'ISWC           ', 'AKA TITLE †', 'AKA TITLE TYPE CODE †',
  'WRITER LAST NAME *', 'WRITER FIRST NAME ', 'WRITER IPI NUMBER', 'WRITER ROLE CODE *', 'MLC PUBLISHER NUMBER',
  'PUBLISHER NAME *', 'PUBLISHER IPI NUMBER *', 'ADMINISTRATOR MLC PUBLISHER NUMBER', 'ADMINISTRATOR NAME †',
  'ADMINISTRATOR IPI NUMBER †', 'COLLECTION SHARE *', 'RECORDING TITLE †', 'RECORDING ARTIST NAME †',
  'RECORDING ISRC', 'RECORDING LABEL'
];
const MOS_MLC_TEMPLATE_SHA256 = '07e2d4c1fc046591cbdf412a2fc373c65dcbf8c944adfcae7b31c440bf87e262';

function mosMlcDemoFixture_() {
  return {
    Works: [
      ['TEST-001', 'Fictional Night Signal', 'NEW_CONFIRMED', '', '', 'YES'],
      ['TEST-002', 'Fictional Existing Work', 'EXISTING', 'DEMO-EXISTING', '', 'NO'],
      ['TEST-003', 'Fictional Ambiguous Work', 'AMBIGUOUS', '', '', 'NO'],
      ['TEST-004', 'Fictional Missing Share', 'NEW_CONFIRMED', '', '', 'YES']
    ],
    'Writers & Shares': [
      ['TEST-001', 'Example', 'Alex', '00000000001', 'CA', 'Fictional Test Publishing', '00000000003', '25'],
      ['TEST-001', 'Sample', 'Sam', '00000000002', 'CA', '', '', ''],
      ['TEST-004', 'Example', 'Alex', '00000000001', 'CA', 'Fictional Test Publishing', '00000000003', '']
    ],
    Recordings: [
      ['TEST-001', 'Fictional Night Signal (Radio Mix)', 'Fictional Artist', 'USZZZ2600001', 'Fictional Label', 'YES'],
      ['TEST-001', 'Fictional Night Signal (Extended Mix)', 'Fictional Artist', 'USZZZ2600002', 'Fictional Label', 'NO']
    ]
  };
}

function mosMlcDemoBinding_() {
  return JSON.parse(PropertiesService.getScriptProperties().getProperty(MOS_MLC_DEMO_BINDING) || 'null');
}

function mosMlcOpenDemo_(binding) {
  const book = SpreadsheetApp.openById(binding.id);
  if (book.getName() !== MOS_MLC_DEMO_NAME) throw Error('MLC_DEV_SHEET_INVALID');
  return book;
}

// Creates one fixed fictional workbook under the DEV deployment account.
function mosMlcSetupDemo() {
  return mosDocumentLock_(() => {
    const properties = PropertiesService.getScriptProperties();
    let binding = mosMlcDemoBinding_();
    if (binding?.ready) return mosMlcReadDemo();
    let book;
    if (binding) {
      book = mosMlcOpenDemo_(binding);
    } else {
      book = SpreadsheetApp.create(MOS_MLC_DEMO_NAME);
      binding = {id: book.getId(), ready: false};
      properties.setProperty(MOS_MLC_DEMO_BINDING, JSON.stringify(binding));
    }
    const fixtures = mosMlcDemoFixture_();
    for (const [name, headers] of Object.entries(MOS_MLC_TABS)) {
      const tab = book.getSheetByName(name) || book.insertSheet(name);
      if (tab.getLastRow()) continue;
      const values = [headers, ...fixtures[name]];
      tab.getRange(1, 1, values.length, headers.length).setNumberFormat('@').setValues(values);
      tab.setFrozenRows(1);
      tab.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    }
    SpreadsheetApp.flush();
    properties.setProperty(MOS_MLC_DEMO_BINDING, JSON.stringify({...binding, ready: true}));
    return mosMlcReadDemo();
  });
}

function mosMlcReadData_() {
  const binding = mosMlcDemoBinding_();
  if (!binding?.ready) return null;
  const book = mosMlcOpenDemo_(binding);
  const rows = {};
  for (const [name, headers] of Object.entries(MOS_MLC_TABS)) {
    const tab = book.getSheetByName(name);
    const rowCount = tab?.getLastRow() || 0;
    if (!rowCount || rowCount > 1001) throw Error('MLC_DEV_SHEET_SIZE_INVALID');
    const [columns, ...data] = tab.getRange(1, 1, rowCount, headers.length).getDisplayValues();
    if (JSON.stringify(columns) !== JSON.stringify(headers)) throw Error('MLC_DEV_HEADERS_CHANGED');
    rows[name] = data.map(row => row.map(value => value.trim())).filter(row => row.some(Boolean));
    if (rows[name].some(row => !/^TEST-[A-Z0-9-]{1,30}$/.test(row[0]) ||
        row.some(value => value.length > 250))) throw Error('MLC_DEV_ROWS_INVALID');
  }
  return {sheetUrl: book.getUrl(), rows};
}

function mosMlcReviewWorks_(rows, realWork = false) {
  const works = rows.Works;
  if (new Set(works.map(row => row[0])).size !== works.length) throw Error('MLC_DUPLICATE_WORK_ID');
  const knownIds = new Set(works.map(row => row[0]));
  const writerRows = rows['Writers & Shares'];
  const recordingRows = rows.Recordings;
  if ([...writerRows, ...recordingRows].some(row => !knownIds.has(row[0]))) throw Error('MLC_ORPHAN_ROW');
  const duplicateTitles = new Set();
  const titles = new Set();
  for (const [,title] of works) {
    const key = title.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
    if (titles.has(key)) duplicateTitles.add(key);
    titles.add(key);
  }
  return works.map(([id, title, lookup, songCode, iswc, approved]) => {
    const writers = writerRows.filter(row => row[0] === id);
    const recordings = recordingRows.filter(row => row[0] === id && row.slice(1).some(Boolean));
    const primary = recordings.filter(row => row[5] === 'YES');
    const issues = [];
    if (!realWork && !/^Fictional\b/i.test(title)) issues.push('Use a fictional work title in MOS DEV.');
    if (id.length > 20) issues.push('Member song IDs can be at most 20 characters.');
    if (lookup === 'EXISTING') issues.push(songCode ? 'Existing work. Review the claim separately.' : 'Existing work needs its MLC Song Code.');
    else if (lookup !== 'NEW_CONFIRMED') issues.push('Resolve the lookup before creating a new-work row.');
    else if (songCode) issues.push('A work with an MLC Song Code cannot enter the new-work export.');
    if (iswc && !/^T-?\d{3}[.-]?\d{3}[.-]?\d{3}-?\d$/.test(iswc)) issues.push('Check the ISWC format.');
    if (approved !== 'YES') issues.push('Test export needs approval in the Sheet.');
    if (duplicateTitles.has(title.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase())) issues.push('Resolve the repeated work title.');
    if (!writers.length || writers.some(([,last, , ipi, role]) =>
      !last || !/^(A|C|CA|AR|AD|SR|SA|TR)$/.test(role) || ipi && !/^\d{9,11}$/.test(ipi))) {
      issues.push('Review writer names, IPI and role codes.');
    }
    const claims = writers.filter(row => row.slice(5).some(Boolean));
    const claimIpis = new Set();
    let shareHundredths = 0;
    let badShare = !claims.length;
    for (const [,,,,,publisher, ipi, share] of claims) {
      const amount = Number(share);
      if (!publisher || !/^\d{9,11}$/.test(ipi) || !/^\d{1,3}(\.\d{1,2})?$/.test(share) ||
          amount <= 0 || amount > 100 || claimIpis.has(ipi)) badShare = true;
      claimIpis.add(ipi);
      shareHundredths += Math.round(amount * 100);
    }
    if (badShare || shareHundredths > 10000) issues.push('Review the controlled collection shares and publisher IPIs.');
    if (recordings.length && primary.length !== 1) issues.push('Select one primary recording for export.');
    for (const [,track, artist, isrc] of primary) {
      if (!track || !artist) issues.push('Enter both recording title and artist for the primary recording.');
      if (isrc && !/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc)) issues.push('Check the primary recording ISRC.');
    }
    const exportRows = issues.length ? [] : writers.map(([,last, first, writerIpi, role, publisher, publisherIpi, share], i) => {
      const [,track = '', artist = '', isrc = '', label = ''] = primary[0] || [];
      return [i ? '' : title, '', i ? '' : id, i ? '' : iswc, '', '',
        last, first, writerIpi, role, '', publisher, publisherIpi, '', '', '',
        share ? Number(share) : '', i ? '' : track, i ? '' : artist, i ? '' : isrc, i ? '' : label];
    });
    return {id, title, lookup, songCode, recordingCount: recordings.length, controlledShare: shareHundredths / 100,
      writerNames: writers.map(([,last, first]) => [first, last].filter(Boolean).join(' ')).filter(Boolean),
      publishers: claims.map((row) => ({name: row[5], ipi: row[6], share: row[7]})), issues, exportRows};
  });
}

function mosMlcReadDemo() {
  const data = mosMlcReadData_();
  if (!data) return {configured: false};
  return {configured: true, sheetUrl: data.sheetUrl, works: mosMlcReviewWorks_(data.rows)};
}

function mosMlcXml_(value) {
  return String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/[&<>"]/g,
    char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[char]);
}

function mosMlcSheetRows_(rows, firstRow) {
  return rows.map((row, index) => {
    const r = index + firstRow;
    const cells = row.map((value, column) => {
      if (value === '') return '';
      const address = String.fromCharCode(65 + column) + r;
      if (typeof value === 'number') return '<c r="' + address + '"><v>' + value + '</v></c>';
      return '<c r="' + address + '" t="inlineStr"><is><t xml:space="preserve">' + mosMlcXml_(value) + '</t></is></c>';
    }).join('');
    return '<row r="' + r + '">' + cells + '</row>';
  }).join('');
}

function mosMlcTemplateXlsx_(rows, templateBase64) {
  if (typeof templateBase64 !== 'string' || templateBase64.length > 200000) throw Error('MLC_TEMPLATE_INVALID');
  const bytes = Utilities.base64Decode(templateBase64);
  const hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes)
    .map(byte => (byte & 255).toString(16).padStart(2, '0')).join('');
  if (hash !== MOS_MLC_TEMPLATE_SHA256) throw Error('Select the verified, unedited MLCBulkWork_V1.2.xlsx template.');
  const parts = Utilities.unzip(Utilities.newBlob(bytes, 'application/zip'));
  const target = 'xl/worksheets/sheet1.xml';
  const sheet = parts.find(part => part.getName() === target);
  if (!sheet) throw Error('MLC_TEMPLATE_INVALID');
  const xml = sheet.getDataAsString();
  const data = /<sheetData>(<row r="1"(?=[ >]).*?<\/row>).*?<\/sheetData>/s;
  if (!data.test(xml) || !/<dimension ref="A1:U11"\s*\/>/.test(xml)) throw Error('MLC_TEMPLATE_INVALID');
  const filled = xml.replace(data, (_whole, header) => '<sheetData>' + header +
    mosMlcSheetRows_(rows, 2) + '</sheetData>').replace(/<dimension ref="A1:U11"\s*\/>/,
      '<dimension ref="A1:U' + (rows.length + 1) + '"/>');
  return Utilities.zip(parts.map(part => part === sheet
    ? Utilities.newBlob(filled, 'application/xml', target) : part), 'MLC-DEV-DO-NOT-UPLOAD.xlsx');
}

function mosMlcDemoXlsx_(rows) {
  const sheetData = mosMlcSheetRows_([MOS_MLC_EXPORT_HEADER, ...rows], 1);
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const sheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const pkg = 'http://schemas.openxmlformats.org/package/2006/';
  const main = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const files = {
    '[Content_Types].xml': '<Types xmlns="' + pkg + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' + main + 'sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="' + main + 'worksheet+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="' + pkg + 'relationships"><Relationship Id="rId1" Type="' + office + '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<workbook xmlns="' + sheet + '" xmlns:r="' + office + '"><sheets><sheet name="DEV - DO NOT UPLOAD" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="' + pkg + 'relationships"><Relationship Id="rId1" Type="' + office + '/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="' + sheet + '"><sheetData>' + sheetData + '</sheetData></worksheet>'
  };
  return Utilities.zip(Object.entries(files).map(([name, xml]) => Utilities.newBlob(xml, 'application/xml', name)),
    'MLC-DEV-DO-NOT-UPLOAD.xlsx');
}

function mosMlcDownloadDemo(templateBase64) {
  const data = mosMlcReadData_();
  if (!data) throw Error('MLC_DEV_NOT_CONFIGURED');
  const rows = mosMlcReviewWorks_(data.rows).flatMap(work => work.exportRows);
  if (!rows.length) throw Error('MLC_NO_APPROVED_ROWS');
  if (rows.length > 300) throw Error('MLC_EXPORT_EXCEEDS_300_ROWS');
  const workbook = templateBase64 === undefined ? mosMlcDemoXlsx_(rows) : mosMlcTemplateXlsx_(rows, templateBase64);
  return {name: workbook.getName(), base64: Utilities.base64Encode(workbook.getBytes()), rows: rows.length};
}

function mosMlcRegistrationRow_(draft) {
  if (!draft || draft.reviewed !== true) throw Error('Confirm the work lookup, credits and collection share.');
  const field = key => {
    const value = draft[key];
    if (typeof value !== 'string' || value.length > 250) throw Error('Check the registration fields.');
    return value.trim();
  };
  const title = field('title');
  if (!title || /^Fictional\b/i.test(title)) throw Error('Enter the real registered title.');
  const id = ''; // Member song ID is optional.
  const writer = [id, field('last'), field('first'), field('writerIpi'), field('role'),
    field('publisher'), field('publisherIpi'), field('share')];
  const track = field('track'), artist = field('artist');
  const isrc = field('isrc').toUpperCase();
  const work = mosMlcReviewWorks_({Works:[[id,title,'NEW_CONFIRMED','',field('iswc'),'YES']],
    'Writers & Shares':[writer], Recordings:track || artist || isrc ? [[id,track,artist,isrc,'','YES']] : []}, true)[0];
  if (work.issues.length) throw Error(work.issues.join(' '));
  return work.exportRows[0];
}

// Transient workbook preparation. No portal credentials or submission.
function mosMlcDownloadRegistration(draft, templateBase64) {
  const row = mosMlcRegistrationRow_(draft);
  const workbook = mosMlcTemplateXlsx_([row], templateBase64);
  return {name:'MLC-New-Work.xlsx', base64:Utilities.base64Encode(workbook.getBytes())};
}

const MOS_MLC_IMPORT_COLUMNS = {
  title: ['work title', 'song title', 'primary title', 'title'],
  id: ['work id', 'member song id', 'members song id'],
  iswc: ['iswc'],
  songCode: ['mlc song code'],
  last: ['writer last name', 'last name'],
  first: ['writer first name', 'first name'],
  writerIpi: ['writer ipi', 'writer ipi number'],
  role: ['writer role', 'writer role code', 'role'],
  publisher: ['publisher', 'publisher name'],
  publisherIpi: ['publisher ipi', 'publisher ipi number'],
  share: ['collection share', 'collection share %', 'controlled share'],
  track: ['recording title'],
  artist: ['recording artist', 'recording artist name'],
  isrc: ['isrc', 'recording isrc']
};

function mosMlcReviewImport_(sheet, sourceRows) {
  const header = sourceRows.shift();
  if (header?.number !== 1) throw Error('Put the column headers in row 1.');
  const columns = {};
  for (const [key, aliases] of Object.entries(MOS_MLC_IMPORT_COLUMNS)) {
    const matches = Object.keys(header.cells).filter(column =>
      aliases.includes(header.cells[column].value.toLowerCase().replace(/[^a-z0-9% ]/g, ' ').replace(/\s+/g, ' ').trim()));
    if (matches.length > 1) throw Error('Keep one column for ' + aliases[0] + '.');
    if (matches.length) columns[key] = matches[0];
  }
  const missing = ['title', 'last', 'role', 'publisher', 'publisherIpi', 'share'].filter(key => !columns[key]);
  if (missing.length) throw Error('Missing columns: ' + missing.map(key => MOS_MLC_IMPORT_COLUMNS[key][0]).join(', ') + '.');
  const groups = new Map();
  let rowCount = 0;
  for (const {number, cells} of sourceRows) {
    if (!Object.values(cells).some(cell => cell.value || cell.formula)) continue;
    if (++rowCount > 300) throw Error('Use at most 300 data rows per upload. Split the list without splitting a work across files.');
    const values = Object.fromEntries(Object.keys(MOS_MLC_IMPORT_COLUMNS).map(key => [key, cells[columns[key]]?.value || '']));
    const share = cells[columns.share];
    if (share?.percentage && /^\d*\.?\d+$/.test(values.share)) {
      values.share = String(Number((Number(values.share) * 100).toPrecision(12)));
    } else if (values.share.endsWith('%')) {
      values.share = values.share.slice(0, -1).trim();
    }
    const id = values.id ? 'id:' + values.id.toUpperCase() : 'row:' + number;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push({number, values, formula: Object.values(columns).some(col => cells[col]?.formula)});
  }
  if (!rowCount) throw Error('Add at least one work below the header row.');

  const specs = {Works: [], 'Writers & Shares': [], Recordings: []};
  const entries = Array.from(groups.values(), (lines, index) => {
    const id = String(index + 1);
    const first = key => lines.find(line => line.values[key])?.values[key] || '';
    const title = first('title');
    const songCode = first('songCode');
    const issues = [];
    if (!title || /^Fictional\b/i.test(title)) issues.push('Enter the real work title.');
    if (first('id').length > 20) issues.push('Work ID can be at most 20 characters.');
    for (const key of ['title', 'iswc', 'track', 'artist', 'isrc']) {
      const distinct = new Set(lines.map(line => line.values[key].toUpperCase()).filter(Boolean));
      if (distinct.size > 1) issues.push('Check conflicting ' + MOS_MLC_IMPORT_COLUMNS[key][0] + ' values for this Work ID.');
    }
    specs.Works.push([id, title, songCode ? 'EXISTING' : 'NEW_CONFIRMED', songCode, first('iswc').toUpperCase(), 'YES']);
    const recording = [first('track'), first('artist'), first('isrc').toUpperCase()];
    if (recording.some(Boolean)) specs.Recordings.push([id, ...recording, '', 'YES']);
    const writers = new Set();
    for (const {number, values, formula} of lines) {
      const {last, first: given, writerIpi, role, publisher, publisherIpi, share} = values;
      const writer = writerIpi || (given + ' ' + last).toUpperCase();
      if (writers.has(writer)) issues.push('Row ' + number + ': repeated writer for this work.');
      writers.add(writer);
      if (formula) issues.push('Row ' + number + ': replace formulas in registration fields with values.');
      if (Object.values(values).some(value => value.length > 250)) issues.push('Row ' + number + ': keep registration fields within 250 characters.');
      if (!last || !/^(A|C|CA|AR|AD|SR|SA|TR)$/i.test(role) || writerIpi && !/^\d{9,11}$/.test(writerIpi)) {
        issues.push('Row ' + number + ': check the writer last name, role code and writer IPI.');
      }
      if ((publisher || publisherIpi || share || lines.length === 1) &&
          (!publisher || !/^\d{9,11}$/.test(publisherIpi) || !/^\d{1,3}(\.\d{1,2})?$/.test(share) ||
           Number(share) <= 0 || Number(share) > 100)) {
        issues.push('Row ' + number + ': enter the publisher, verified IPI and a collection share above 0% and up to 100%.');
      }
      specs['Writers & Shares'].push([id, last, given, writerIpi, role.toUpperCase(), publisher, publisherIpi, share]);
    }
    return {memberId: first('id'), sourceRows: lines.map(line => line.number), issues};
  });
  const exportRows = [];
  const works = mosMlcReviewWorks_(specs, true).map(({title, writerNames, publishers, issues, exportRows: rows}, i) => {
    const entry = entries[i];
    const allIssues = [...entry.issues, ...issues];
    if (!allIssues.length) {
      rows[0][2] = entry.memberId;
      exportRows.push(...rows);
    }
    return {title, writerNames, publishers, sourceRows: entry.sourceRows, issues: allIssues};
  });
  return {sheet, rowCount, works, exportRows, ready: works.every(work => !work.issues.length)};
}

function mosMlcInspectImport(sourceBase64) {
  const {sheet, rows} = mosMlcReadImportXlsx_(sourceBase64);
  const {exportRows, ...preview} = mosMlcReviewImport_(sheet, rows);
  return preview;
}

function mosMlcDownloadImport(sourceBase64, templateBase64, approved) {
  if (approved !== true) throw Error('Confirm the batch review before downloading.');
  const {sheet, rows} = mosMlcReadImportXlsx_(sourceBase64);
  const batch = mosMlcReviewImport_(sheet, rows);
  if (!batch.ready) throw Error('Fix the flagged rows and check the workbook again.');
  const workbook = mosMlcTemplateXlsx_(batch.exportRows, templateBase64);
  return {name: 'MLC-New-Works.xlsx', base64: Utilities.base64Encode(workbook.getBytes())};
}

function mosMlcCheckImportZip_(bytes) {
  const uint = (offset, length) => {
    let result = 0;
    for (let i = length - 1; i >= 0; i--) result = result * 256 + (bytes[offset + i] & 255);
    return result;
  };
  const invalid = () => { throw Error('Use an unencrypted .xlsx file saved by Excel or Google Sheets.'); };
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) {
    if (uint(end, 4) === 0x06054b50 && end + 22 + uint(end + 20, 2) === bytes.length) break;
  }
  if (end < Math.max(0, bytes.length - 65557) || uint(end + 4, 4)) invalid();
  const count = uint(end + 10, 2);
  let offset = uint(end + 16, 4);
  if (!count || count > 256 || count !== uint(end + 8, 2) || offset + uint(end + 12, 4) !== end) invalid();
  let expanded = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || uint(offset, 4) !== 0x02014b50 || uint(offset + 8, 2) & 1) invalid();
    expanded += uint(offset + 24, 4);
    if (expanded > 8 * 1024 * 1024) throw Error('The workbook is too large to inspect. Copy the registration list into a smaller workbook.');
    offset += 46 + uint(offset + 28, 2) + uint(offset + 30, 2) + uint(offset + 32, 2);
  }
  if (offset !== end) invalid();
}

function mosMlcReadImportXlsx_(base64) {
  if (typeof base64 !== 'string' || !base64 || base64.length > 1398104) throw Error('Choose an .xlsx file up to 1 MB.');
  const bytes = Utilities.base64Decode(base64);
  mosMlcCheckImportZip_(bytes);
  let parts;
  try {
    parts = Utilities.unzip(Utilities.newBlob(bytes, 'application/zip'));
  } catch (_) {
    throw Error('Could not open that workbook. Save a fresh copy as .xlsx and try again.');
  }
  const files = new Map(parts.map(part => [part.getName(), part]));
  const xml = path => {
    const file = files.get(path);
    if (!file) return null;
    try {
      const content = file.getDataAsString('UTF-8').replace(/^\ufeff/, '');
      if (/<!DOCTYPE|<!ENTITY/i.test(content)) throw Error('Unsupported XML');
      return XmlService.parse(content).getRootElement();
    } catch (_) {
      throw Error('Could not read the workbook data. Save a fresh copy as .xlsx and try again.');
    }
  };
  const attr = (element, name) => element?.getAttribute(name)?.getValue() || '';
  const workbook = xml('xl/workbook.xml');
  const rels = xml('xl/_rels/workbook.xml.rels');
  const ns = workbook?.getNamespace();
  const tabs = workbook?.getChild('sheets', ns)?.getChildren('sheet', ns) || [];
  const sheet = tabs.find(tab => attr(tab, 'name').toLowerCase() === 'works') || tabs[0];
  const rns = XmlService.getNamespace('http://schemas.openxmlformats.org/officeDocument/2006/relationships');
  const sheetId = sheet?.getAttribute('id', rns)?.getValue();
  const relationship = rels?.getChildren('Relationship', rels.getNamespace())
    .find(item => attr(item, 'Id') === sheetId && attr(item, 'Type').endsWith('/worksheet') && !attr(item, 'TargetMode'));
  const target = attr(relationship, 'Target').replace(/^\/?xl\//, '');
  const grid = /^worksheets\/[\w.-]+\.xml$/.test(target) ? xml('xl/' + target) : null;
  const data = grid?.getChild('sheetData', ns);
  if (!data) throw Error('No worksheet was found. Put the registration list on a Works tab or the first worksheet.');

  const text = node => !node ? '' : (node.getChildText('t', ns) ||
    node.getChildren('r', ns).map(run => run.getChildText('t', ns) || '').join(''));
  const strings = xml('xl/sharedStrings.xml')?.getChildren('si', ns).map(text) || [];
  const styles = xml('xl/styles.xml');
  const percentFormats = new Set(['9', '10']);
  for (const format of styles?.getChild('numFmts', ns)?.getChildren('numFmt', ns) || []) {
    if (attr(format, 'formatCode').replace(/"[^"]*"|\\./g, '').includes('%')) percentFormats.add(attr(format, 'numFmtId'));
  }
  const percentStyles = (styles?.getChild('cellXfs', ns)?.getChildren('xf', ns) || [])
    .map(style => percentFormats.has(attr(style, 'numFmtId')));
  const rows = data.getChildren('row', ns).map((row, index) => {
    const cells = {};
    for (const cell of row.getChildren('c', ns)) {
      const column = attr(cell, 'r').match(/^[A-Z]+/)?.[0];
      if (!column) throw Error('Save the list as a new .xlsx workbook and try again.');
      const type = attr(cell, 't');
      const raw = cell.getChildText('v', ns) || '';
      const value = type === 'inlineStr' ? text(cell.getChild('is', ns))
        : type === 's' ? (strings[Number(raw)] || '') : raw;
      cells[column] = {value: value.trim(), formula: Boolean(cell.getChild('f', ns)) || type === 'e',
        percentage: (!type || type === 'n') && percentStyles[Number(attr(cell, 's'))] === true};
    }
    return {number: Number(attr(row, 'r')) || index + 1, cells};
  });
  return {sheet: attr(sheet, 'name'), rows};
}

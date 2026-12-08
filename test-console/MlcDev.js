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

function mosMlcReviewWorks_(rows) {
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
    if (!/^Fictional\b/i.test(title)) issues.push('Use a fictional work title in MOS DEV.');
    if (id.length > 20) issues.push('Member song IDs can be at most 20 characters.');
    if (lookup === 'EXISTING') issues.push(songCode ? 'Existing work. Review the claim separately.' : 'Existing work needs its MLC Song Code.');
    else if (lookup !== 'NEW_CONFIRMED') issues.push('Resolve the lookup before creating a new-work row.');
    else if (songCode) issues.push('A work with an MLC Song Code cannot enter the new-work export.');
    if (iswc && !/^T-?\d{3}[.-]?\d{3}[.-]?\d{3}-?\d$/.test(iswc)) issues.push('Check the ISWC format.');
    if (approved !== 'YES') issues.push('Test export needs approval in the Sheet.');
    if (duplicateTitles.has(title.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase())) issues.push('Resolve the repeated work title.');
    if (!writers.length || writers.some(([,last, , ipi, role]) =>
      !last || !/^(A|C|CA|AR|AD|SR|SA|TR|PA)$/.test(role) || ipi && !/^\d{9,11}$/.test(ipi))) {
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

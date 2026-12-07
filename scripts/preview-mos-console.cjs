// Local only. Run from the repository with node scripts/preview-mos-console.cjs.
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {createServer} = require('node:http');
const {runInNewContext} = require('node:vm');
const {execFileSync} = require('node:child_process');

const read = name => readFileSync(join(__dirname, '../test-console', name), 'utf8');

// Expand only the console's static includes. Browser tests supply their own RPC handlers.
function renderConsole(view = 'overview') {
  const initial = ['reports', 'mlc', 'developer'].includes(view) ? view : 'overview';
  return read('Index.html')
    .replace(/<\?!= mosView_\('(\w+)'\) \?>/g, (_, name) => read(name + '.html'))
    .replace('<?= initialView ?>', initial)
    .replace('<?= consoleUrl ?>', 'http://127.0.0.1:4319/');
}
module.exports = {renderConsole};

function fixtures() {
  // Reuse the actual fictional records, eligibility rules and workbook XML offline.
  const Utilities = {
    newBlob: (xml, type, name) => ({xml, name}),
    zip(parts, name) {
      const base64 = execFileSync('python3', ['-c', [
        'import io, json, sys, zipfile, base64',
        'out = io.BytesIO()',
        'with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:',
        '    for part in json.load(sys.stdin): archive.writestr(part["name"], part["xml"])',
        'print(base64.b64encode(out.getvalue()).decode())'
      ].join('\n')], {input: JSON.stringify(parts), encoding: 'utf8'}).trim();
      return {name, base64};
    }
  };
  const mlc = runInNewContext(read('MlcDev.js') +
    '\n({fixture: mosMlcDemoFixture_, review: mosMlcReviewWorks_, workbook: mosMlcDemoXlsx_})', {Utilities});
  const input = mlc.fixture();
  const works = mlc.review(input);
  const rows = works.flatMap(work => work.exportRows);
  input.Works[0][2] = 'AMBIGUOUS';
  const workflows = runInNewContext(read('Console.js') + '\nmosListWorkflows()');
  return {works, ineligible: mlc.review(input), file: {...mlc.workbook(rows), rows: rows.length}, workflows};
}

if (require.main === module) {
  const data = JSON.stringify(fixtures()).replaceAll('<', '\\u003c');
  const port = 4319;
  createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/') return res.writeHead(404).end();
    const mock = readFileSync(join(__dirname, 'mos-console-mocks.js'), 'utf8');
    const html = renderConsole(url.searchParams.get('workflow'))
      .replace('</head>', () => '<script>const fixtures = ' + data + ';\n' + mock + '</script></head>');
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(html);
  }).listen(port, '127.0.0.1', () => console.log('Mock MOS console at http://127.0.0.1:' + port));
}

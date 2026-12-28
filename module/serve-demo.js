const http = require('http');
const fs = require('fs');
const path = require('path');
const PORT = process.env.PORT || 8096;
const ROOT = __dirname;
http.createServer((req, res) => {
  const p = req.url.split('?')[0] === '/' ? '/demo.html' : req.url.split('?')[0];
  const file = path.join(ROOT, p);
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    const type = file.endsWith('.js') ? 'text/javascript' : 'text/html';
    res.writeHead(200, { 'content-type': type });
    res.end(buf);
  });
}).listen(PORT, () => console.log('demo on ' + PORT));

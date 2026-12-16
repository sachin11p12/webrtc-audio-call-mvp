const http = require('http');
const https = require('https');
const net = require('net');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 5173;
const HOST = process.env.HOST || '0.0.0.0';
const BACKEND_URL = new URL(process.env.BACKEND_URL || 'http://127.0.0.1:3000');
const ROOT_DIR = __dirname;
const DEFAULT_PFX_PATH = path.join(ROOT_DIR, 'certs', 'dev-cert.pfx');
const PFX_PASSPHRASE = process.env.SSL_PFX_PASSPHRASE || 'webrtc-dev';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function proxyHttpToBackend(req, res) {
  const proxyReq = http.request(
    {
      hostname: BACKEND_URL.hostname,
      port: Number(BACKEND_URL.port) || 3000,
      path: req.url,
      method: req.method,
      headers: {
        ...req.headers,
        host: BACKEND_URL.host,
      },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    res.end(`Signaling backend unreachable (${err.message})`);
  });

  req.pipe(proxyReq);
}

function handleUpgrade(req, socket, head) {
  if (!req.url || !req.url.startsWith('/socket.io')) {
    socket.destroy();
    return;
  }

  const backendPort = Number(BACKEND_URL.port) || 3000;
  const upstream = net.connect(backendPort, BACKEND_URL.hostname, () => {
    const headerLines = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      const value =
        name.toLowerCase() === 'host' ? BACKEND_URL.host : req.rawHeaders[i + 1];
      headerLines.push(`${name}: ${value}`);
    }

    const requestHead =
      `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n` +
      `${headerLines.join('\r\n')}\r\n\r\n`;

    upstream.write(requestHead);
    if (head && head.length > 0) {
      upstream.write(head);
    }

    socket.pipe(upstream);
    upstream.pipe(socket);
  });

  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
}

function requestListener(req, res) {
  const requestPath = (req.url || '/').split('?')[0];

  if (
    requestPath.startsWith('/socket.io') ||
    requestPath.startsWith('/recordings')
  ) {
    proxyHttpToBackend(req, res);
    return;
  }

  const relativePath =
    requestPath === '/' ? 'index.html' : requestPath.replace(/^\/+/, '');
  const resolvedPath = path.resolve(ROOT_DIR, relativePath);

  if (!resolvedPath.startsWith(ROOT_DIR) || resolvedPath.startsWith(path.join(ROOT_DIR, 'certs'))) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(resolvedPath, (err, data) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500, {
        'Content-Type': 'text/plain; charset=utf-8',
      });
      res.end(err.code === 'ENOENT' ? 'Not Found' : 'Internal Server Error');
      return;
    }

    const ext = path.extname(resolvedPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    });
    res.end(data);
  });
}

const useHttps =
  process.env.HTTPS !== 'false' && fs.existsSync(DEFAULT_PFX_PATH);

const server = useHttps
  ? https.createServer(
      {
        pfx: fs.readFileSync(DEFAULT_PFX_PATH),
        passphrase: PFX_PASSPHRASE,
      },
      requestListener,
    )
  : http.createServer(requestListener);

server.on('upgrade', handleUpgrade);

server.listen(PORT, HOST, () => {
  const protocol = useHttps ? 'https' : 'http';
  console.log(
    `Frontend server running at ${protocol}://${HOST}:${PORT} (proxying /socket.io -> ${BACKEND_URL.origin})`,
  );
});

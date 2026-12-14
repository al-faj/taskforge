import net from "node:net";
import tls from "node:tls";

const mode = process.argv[2];

function checkPort(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, host, () => {
      socket.end();
      resolve("open");
    });
    socket.on("error", () => resolve("closed"));
    socket.setTimeout(2_000, () => {
      socket.destroy();
      resolve("timeout");
    });
  });
}

async function verifyRunner() {
  const checks = [
    ["n8n-broker", 5679],
    ["10.46.0.20", 5680],
    ["10.46.0.20", 5681],
    ["10.46.0.20", 5682],
  ];

  for (const [host, port] of checks) {
    console.log(`${host}:${port}=${await checkPort(host, port)}`);
  }

  if ((await checkPort("n8n-broker", 5679)) !== "open") {
    throw new Error("n8n task broker is unavailable");
  }
}

async function verifyN8n() {
  const base = "https://n8n.internal:5678";

  await new Promise((resolve, reject) => {
    const socket = tls.connect(
      {
        host: "n8n.internal",
        port: 5678,
        servername: "n8n.internal",
        rejectUnauthorized: true,
      },
      () => {
        if (!socket.authorized) {
          reject(new Error(socket.authorizationError));
          return;
        }
        console.log("TLS_HOSTNAME_OK", socket.getPeerCertificate().subject.CN);
        socket.end();
        resolve();
      },
    );
    socket.on("error", reject);
    socket.setTimeout(5_000, () => socket.destroy(new Error("TLS timeout")));
  });

  const health = await fetch(`${base}/healthz`);
  if (!health.ok) throw new Error(`health endpoint returned ${health.status}`);

  const response = await fetch(`${base}/`);
  if (!response.ok) throw new Error(`UI returned ${response.status}`);
  const html = await response.text();
  const assets = [
    ...new Set(
      [...html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:\?[^"']*)?)["']/g)].map(
        (match) => match[1],
      ),
    ),
  ];
  if (assets.length < 2) throw new Error("precompiled UI assets were not found");

  for (const asset of assets) {
    const assetResponse = await fetch(new URL(asset, `${base}/`));
    if (!assetResponse.ok) {
      throw new Error(`${asset} returned ${assetResponse.status}`);
    }
    await assetResponse.arrayBuffer();
  }

  console.log("HTTPS_HEALTH_UI_ASSETS_OK", assets.length);
}

if (mode === "runner") {
  await verifyRunner();
} else if (mode === "n8n") {
  await verifyN8n();
} else {
  throw new Error("usage: node verify-runtime.mjs <runner|n8n>");
}

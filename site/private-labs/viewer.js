'use strict';
(async function openLab() {
  const demo = new URLSearchParams(location.search).get('demo');
  const blobs = { pcie: './pcie.bin', axi: './axi.bin', gpu: './gpu.bin', routing: './routing.bin' };
  const status = document.getElementById('status');
  const fragment = new URLSearchParams(location.hash.slice(1));
  const keyText = fragment.get('key') || history.state?.key;
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);

  if (!Object.hasOwn(blobs, demo) || !keyText || !/^[A-Za-z0-9_-]{43}$/.test(keyText)) {
    status.textContent = '请从私有仓库 README 点击对应演示的完整链接。';
    return;
  }

  try {
    const keyBytes = Uint8Array.from(atob(keyText.replace(/-/g, '+').replace(/_/g, '/') + '='), ch => ch.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
    const response = await fetch(blobs[demo], { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error('asset unavailable');
    const bytes = new Uint8Array(await response.arrayBuffer());
    const html = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: bytes.slice(0, 12),
      additionalData: new TextEncoder().encode('playground-lab-v1/' + demo)
    }, key, bytes.slice(12));

    history.replaceState({ key: keyText }, '', location.pathname + location.search);
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(html), 'text/html');
    // Demos are self-contained. Keep the original local document references readable as citations.
    for (const link of doc.querySelectorAll('a[href]')) {
      if (link.getAttribute('href').startsWith('#')) continue;
      // One lab updates its source anchor as the packet format changes.
      link.removeAttribute('href');
      link.title = '出处见本地资料库';
    }
    const policy = doc.createElement('meta');
    policy.httpEquiv = 'Content-Security-Policy';
    policy.content = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
    doc.head.prepend(policy);
    const frame = document.getElementById('lab');
    frame.srcdoc = '<!doctype html>' + doc.documentElement.outerHTML;
    frame.hidden = false;
    document.title = doc.title + ' · Protocol Playground';
    document.getElementById('notice').hidden = true;
  } catch {
    status.textContent = '无法打开演示。请从私有 README 重新打开最新入口，并确认网络能访问 GitHub Pages。';
  }
})();

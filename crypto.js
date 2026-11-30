function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export async function decryptSnapshotBundle(bundle, password) {
  if (!window.crypto || !window.crypto.subtle) {
    throw new Error(
      "WebCrypto недоступен. Откройте сайт по HTTPS (GitHub Pages) или через http://127.0.0.1."
    );
  }
  if (!bundle || bundle.version !== 1 || bundle.cipher !== "AES-256-GCM") {
    throw new Error("Неподдерживаемый формат зашифрованной базы.");
  }

  const encoder = new TextEncoder();
  const salt = base64ToBytes(bundle.salt);
  const iv = base64ToBytes(bundle.iv);
  const ciphertext = base64ToBytes(bundle.ciphertext);
  const iterations = Number(bundle.iterations || 310000);

  const keyMaterial = await window.crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  );

  const aesKey = await window.crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );

  let plaintextBuf;
  try {
    plaintextBuf = await window.crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      aesKey,
      ciphertext
    );
  } catch {
    throw new Error("Неверный пароль или повреждённый файл базы.");
  }

  const text = new TextDecoder().decode(plaintextBuf);
  return JSON.parse(text);
}

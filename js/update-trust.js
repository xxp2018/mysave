/* Signed update manifest verification shared by browser and Android WebView. */
window.UpdateTrust = (function () {
  'use strict';
  var PUBLIC_KEY = 'MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAvgtesYv74a7ZXKTXwyFXa68SRMevWUnBrIJvuUbQZTN+sob3Zz+BpEfKufDcopi7/v9Im5oiQ+bvDoFwW/Swvli9QAeKwhI6ED1pXMs0tCQBYuGa4K4/bXxVGGqmREla+ivQfjRHt5ht4kECkPdQcaKDbRbNEO0MthWDtwe5rZV9hKZ829JqMlaVOw5/7pW9Z7OOxfdArCnKO4sAhx3619ND49s8TP+06ogitjinEegnwYnOpYdd8Mkh7L4dzPswZS3/FjdLjLmmzTNXxOcI3+HyLpG16hkPZ9sqt7686Y1h+PeMhCKoUkAZ3KXpU73CBm8Nhczy8DAGM25qrqMkDNN+NzzttvSMvhGk+OWas/rzK9cYjIFVsRc4FqolY8aPREG+nnCErjkETTWW59n8U2e1CsL8Vk3TWJvWE2VLxJDFRkRT0mxPeW4DSAwFyyV9FShLJXp71x98VunYTefZ/Qc8bH66PeYS1+BSHh4FFdKD2YS2VGpxHv1DvotO2okfAgMBAAE=';
  function decodeB64(text) {
    var raw = atob(String(text || '')), bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }
  function validateManifest(info) {
    if (!info || !/^\d+(?:\.\d+){1,3}$/.test(String(info.version || ''))) throw new Error('可信更新清单内容无效');
    if (!Number.isInteger(info.versionCode) || info.versionCode < 1) throw new Error('可信更新版本号无效');
    if (typeof info.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(info.sha256)) throw new Error('缺少有效 APK 指纹');
    if (typeof info.url !== 'string' || !Array.isArray(info.notes) || !info.notes.every(function (x) { return typeof x === 'string'; }) || typeof info.force !== 'boolean') throw new Error('更新清单字段不完整');
    var u;
    try { u = new URL(info.url); } catch (e) { throw new Error('更新包地址无效'); }
    if (u.protocol !== 'https:' || u.hostname !== 'softprogram.tos-cn-beijing.volces.com' || (u.port && u.port !== '443') || u.username || u.password || u.pathname !== '/mysoft/stockpan-update.bin' || u.search || u.hash) throw new Error('更新包地址不受信任');
    if (info.date != null && typeof info.date !== 'string') throw new Error('更新日期无效');
    return info;
  }
  function acceptEnvelope(envelope, signedInfo) {
    validateManifest(signedInfo);
    ['version', 'versionCode', 'date', 'url', 'notes', 'force', 'sha256'].forEach(function (key) {
      if (JSON.stringify(envelope[key]) !== JSON.stringify(signedInfo[key])) throw new Error('更新清单签名字段不匹配：' + key);
    });
    return signedInfo;
  }
  function verifyEnvelope(envelope, publicKeyB64) {
    var i = envelope && envelope.integrity;
    if (!i || i.alg !== 'RS256' || typeof i.payload !== 'string' || typeof i.signature !== 'string') return Promise.reject(new Error('更新清单缺少可信签名'));
    if (!window.crypto || !window.crypto.subtle || typeof TextDecoder === 'undefined') return Promise.reject(new Error('当前环境无法验证更新签名'));
    var payload, signature, keyBytes;
    try { payload = decodeB64(i.payload); signature = decodeB64(i.signature); keyBytes = decodeB64(publicKeyB64 || PUBLIC_KEY); }
    catch (e) { return Promise.reject(new Error('更新签名编码无效')); }
    if (payload.length > 16384 || signature.length > 1024) return Promise.reject(new Error('更新签名数据超限'));
    return window.crypto.subtle.importKey('spki', keyBytes, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
      .then(function (key) { return window.crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, payload); })
      .then(function (ok) {
        if (!ok) throw new Error('更新清单签名验证失败');
        var signedInfo;
        try { signedInfo = JSON.parse(new TextDecoder().decode(payload)); } catch (e) { throw new Error('签名清单内容无法解析'); }
        return acceptEnvelope(envelope, signedInfo);
      });
  }
  function sha256Blob(blob) {
    if (!window.crypto || !window.crypto.subtle) return Promise.reject(new Error('当前环境无法校验 APK 指纹'));
    return blob.arrayBuffer().then(function (bytes) {
      return window.crypto.subtle.digest('SHA-256', bytes).then(function (digest) {
        return Array.prototype.map.call(new Uint8Array(digest), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
      });
    });
  }
  function verifyBlob(blob, expected) {
    return sha256Blob(blob).then(function (actual) {
      if (actual.toLowerCase() !== String(expected || '').toLowerCase()) throw new Error('APK 指纹校验失败，已阻止安装');
      return actual;
    });
  }
  return { validateManifest: validateManifest, acceptEnvelope: acceptEnvelope, verifyEnvelope: verifyEnvelope, sha256Blob: sha256Blob, verifyBlob: verifyBlob };
})();

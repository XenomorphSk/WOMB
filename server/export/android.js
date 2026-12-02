/**
 * Android APK without Gradle or Android Studio. Only a Java runtime (JRE 11+) is needed; the rest is downloaded once:
 *   build-tools (aapt2, d8, zipalign, apksigner) + android.jar (platform 34) + ecj (Eclipse Java compiler, runs on a JRE).
 * The APK is a fullscreen WebView that serves the web build from the APK's assets on https://appassets.androidplatform.net/
 * (a secure origin, so ES modules, WebGL, WebAudio and fetch work as on the web).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { cached, toolchainDir, run, mb, javaBin, keytoolBin, TOOLCHAINS } from './tools.js';
import { which } from '../util.js';

const BUILD_TOOLS = { name: 'build-tools_r34-linux.zip', url: 'https://dl.google.com/android/repository/build-tools_r34-linux.zip', dir: 'android-34' };
const BUILD_TOOLS_WIN = { name: 'build-tools_r34-windows.zip', url: 'https://dl.google.com/android/repository/build-tools_r34-windows.zip', dir: 'android-34' };
const BUILD_TOOLS_MAC = { name: 'build-tools_r34-macosx.zip', url: 'https://dl.google.com/android/repository/build-tools_r34-macosx.zip', dir: 'android-34' };
const PLATFORM = { name: 'platform-34-ext7_r03.zip', url: 'https://dl.google.com/android/repository/platform-34-ext7_r03.zip' };
const ECJ = { name: 'ecj-3.33.0.jar', url: 'https://repo1.maven.org/maven2/org/eclipse/jdt/ecj/3.33.0/ecj-3.33.0.jar' };

async function findFile(dir, name) {
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { const r = await findFile(f, name); if (r) return r; } else if (e.name === name) return f;
  }
  return null;
}

async function toolchain(log) {
  const java = javaBin();
  if (!java) throw new Error('Java não encontrado. Instale um JRE/JDK 11+ (ex.: sudo apt install default-jre) para gerar APKs.');
  const bt = process.platform === 'win32' ? BUILD_TOOLS_WIN : process.platform === 'darwin' ? BUILD_TOOLS_MAC : BUILD_TOOLS;
  const [btDir, platDir, ecj] = await Promise.all([toolchainDir(bt.name.replace(/\.zip$/, ''), bt.url, log),
    toolchainDir(PLATFORM.name.replace(/\.zip$/, ''), PLATFORM.url, log), cached(ECJ.name, ECJ.url, log)]);
  log({ type: 'log', text: 'preparando ferramentas Android…' });
  const exe = process.platform === 'win32' ? '.exe' : '';
  const tc = {
    java, ecj,
    aapt2: await findFile(btDir, 'aapt2' + exe),
    zipalign: await findFile(btDir, 'zipalign' + exe),
    d8: await findFile(btDir, 'd8.jar'),
    apksigner: await findFile(btDir, 'apksigner.jar'),
    androidJar: await findFile(platDir, 'android.jar'),
  };
  for (const [k, v] of Object.entries(tc)) if (!v) throw new Error(`ferramenta Android ausente: ${k}`);
  if (process.platform !== 'win32') { await fsp.chmod(tc.aapt2, 0o755); await fsp.chmod(tc.zipalign, 0o755); }
  tc.libDir = path.join(path.dirname(tc.zipalign), 'lib64');
  return tc;
}

async function debugKeystore(log) {
  const ks = path.join(TOOLCHAINS, 'womb-debug.keystore');
  if (fs.existsSync(ks)) return { ks, pass: 'android', alias: 'womb' };
  const keytool = keytoolBin();
  if (!keytool) throw new Error('keytool não encontrado (vem com o Java).');
  log({ type: 'log', text: 'criando chave de assinatura de debug…' });
  await fsp.mkdir(TOOLCHAINS, { recursive: true });
  await run(keytool, ['-genkeypair', '-keystore', ks, '-storepass', 'android', '-keypass', 'android', '-alias', 'womb', '-keyalg', 'RSA', '-keysize', '2048',
    '-validity', '10000', '-dname', 'CN=Womb Debug, O=Womb, C=BR', '-storetype', 'PKCS12'], { log });
  return { ks, pass: 'android', alias: 'womb' };
}

const xml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

const MANIFEST = ({ pkg, label, orientation, versionCode, versionName }) => `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="${pkg}" android:versionCode="${versionCode}" android:versionName="${xml(versionName)}">
  <uses-permission android:name="android.permission.INTERNET" />
  <uses-permission android:name="android.permission.VIBRATE" />
  <uses-feature android:glEsVersion="0x00030000" android:required="false" />
  <application android:label="${xml(label)}" android:icon="@mipmap/ic_launcher" android:hardwareAccelerated="true"
      android:theme="@android:style/Theme.Black.NoTitleBar.Fullscreen" android:allowBackup="true" android:largeHeap="true">
    <activity android:name=".MainActivity" android:exported="true" android:launchMode="singleTask" android:screenOrientation="${orientation}"
        android:configChanges="orientation|screenSize|smallestScreenSize|screenLayout|keyboard|keyboardHidden|navigation|uiMode|density">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
    </activity>
  </application>
</manifest>
`;

const ACTIVITY = pkg => `package ${pkg};

import android.app.Activity;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.net.Uri;
import java.io.InputStream;
import java.util.HashMap;

/** Womb Android runtime: fullscreen WebView serving the game from the APK assets on a secure https origin. */
public class MainActivity extends Activity {
  private static final String HOST = "appassets.androidplatform.net";
  private static final HashMap<String, String> MIME = new HashMap<>();
  static {
    String[] m = { "html", "text/html", "js", "text/javascript", "mjs", "text/javascript", "css", "text/css", "json", "application/json",
      "wasm", "application/wasm", "png", "image/png", "jpg", "image/jpeg", "jpeg", "image/jpeg", "gif", "image/gif", "webp", "image/webp",
      "svg", "image/svg+xml", "mp3", "audio/mpeg", "ogg", "audio/ogg", "wav", "audio/wav", "m4a", "audio/mp4", "mp4", "video/mp4",
      "webm", "video/webm", "glb", "model/gltf-binary", "gltf", "model/gltf+json", "ttf", "font/ttf", "otf", "font/otf", "woff", "font/woff", "woff2", "font/woff2" };
    for (int i = 0; i < m.length; i += 2) MIME.put(m[i], m[i + 1]);
  }
  private WebView web;

  @Override protected void onCreate(Bundle state) {
    super.onCreate(state);
    requestWindowFeature(Window.FEATURE_NO_TITLE);
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON | WindowManager.LayoutParams.FLAG_FULLSCREEN);
    if (Build.VERSION.SDK_INT >= 28) getWindow().getAttributes().layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
    web = new WebView(this);
    web.setBackgroundColor(0xff000000);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setDatabaseEnabled(true);
    s.setMediaPlaybackRequiresUserGesture(false);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setLoadWithOverviewMode(true);
    s.setUseWideViewPort(true);
    s.setSupportZoom(false);
    web.setWebChromeClient(new WebChromeClient());
    web.setWebViewClient(new WebViewClient() {
      @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
        Uri u = req.getUrl();
        if (!HOST.equals(u.getHost())) return null;
        String p = u.getPath();
        if (p == null || p.endsWith("/")) p = (p == null ? "/" : p) + "index.html";
        if (p.contains("..")) return null;
        String ext = p.lastIndexOf('.') >= 0 ? p.substring(p.lastIndexOf('.') + 1).toLowerCase() : "";
        String mime = MIME.containsKey(ext) ? MIME.get(ext) : "application/octet-stream";
        try {
          InputStream in = getAssets().open("game" + p);
          WebResourceResponse r = new WebResourceResponse(mime, mime.startsWith("text/") || ext.equals("json") ? "utf-8" : null, in);
          HashMap<String, String> h = new HashMap<>();
          h.put("Access-Control-Allow-Origin", "*");
          h.put("Cache-Control", "no-cache");
          r.setResponseHeaders(h);
          return r;
        } catch (Exception e) {
          return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, null);
        }
      }
    });
    setContentView(web);
    immersive();
    web.loadUrl("https://" + HOST + "/index.html");
  }
  private void immersive() {
    web.setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
      | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
  }
  @Override public void onWindowFocusChanged(boolean focus) { super.onWindowFocusChanged(focus); if (focus) immersive(); }
  @Override protected void onPause() { super.onPause(); web.onPause(); web.pauseTimers(); }
  @Override protected void onResume() { super.onResume(); web.onResume(); web.resumeTimers(); immersive(); }
  @Override public void onBackPressed() { if (web.canGoBack()) web.goBack(); else super.onBackPressed(); }
  @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }
}
`;

// ---------------------------------------------------------------- icon (PNG encoder, no dependencies)
function png(w, h, pixel) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) { const [r, g, b, a] = pixel(x, y); raw.set([r, g, b, a], y * (w * 4 + 1) + 1 + x * 4); }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/** Default icon: the Womb orb. */
function wombIcon(size) {
  return png(size, size, (x, y) => {
    const u = (x + 0.5) / size * 2 - 1, v = (y + 0.5) / size * 2 - 1;
    const bg = Math.hypot(u, v) < 0.98;
    if (!bg) return [0, 0, 0, 0];
    const d = Math.hypot(u - 0.12, v - 0.1), o = Math.hypot(u, v);
    if (d < 0.22) return [13, 8, 17, 255];
    if (o < 0.62) { const t = Math.min(1, o / 0.62); return [Math.round(228 + 27 * (1 - t)), Math.round(87 + 70 * (1 - t)), Math.round(124 + 50 * (1 - t)), 255]; }
    return [21, 14, 27, 255];
  });
}

/** Build a signed APK from a web build. Returns { apk }. */
export async function buildAndroid({ webDir, outRoot, projectDir, name, title, version = '1.0.0', orientation = 'sensorLandscape', log = () => {} }) {
  if (!which('zip') && process.platform !== 'win32') throw new Error('o comando "zip" é necessário (sudo apt install zip).');
  const tc = await toolchain(log);
  const pkgId = 'com.womb.' + (name.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^(\d)/, '_$1') || 'game');
  const outDir = path.join(outRoot, 'android');
  const work = path.join(outDir, 'build');
  await fsp.rm(outDir, { recursive: true, force: true });
  await fsp.mkdir(path.join(work, 'res', 'mipmap-xxxhdpi'), { recursive: true });
  const env = { LD_LIBRARY_PATH: [tc.libDir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') };
  const opt = { cwd: work, env, log };

  // resources: icon (project icon.png if it exists)
  const iconSrc = ['icon.png', 'assets/icon.png', 'assets/textures/icon.png'].map(f => path.join(projectDir, f)).find(f => fs.existsSync(f));
  await fsp.writeFile(path.join(work, 'res', 'mipmap-xxxhdpi', 'ic_launcher.png'), iconSrc ? await fsp.readFile(iconSrc) : wombIcon(192));
  const [maj = 1, min = 0, pat = 0] = String(version).split('.').map(n => parseInt(n) || 0);
  await fsp.writeFile(path.join(work, 'AndroidManifest.xml'), MANIFEST({ pkg: pkgId, label: title, orientation, versionCode: maj * 10000 + min * 100 + pat, versionName: version }));

  log({ type: 'log', text: 'aapt2: compilando recursos e manifesto…' });
  await run(tc.aapt2, ['compile', '--dir', 'res', '-o', 'res.zip'], opt);
  await run(tc.aapt2, ['link', '-o', 'base.apk', '-I', tc.androidJar, '--manifest', 'AndroidManifest.xml', '-R', 'res.zip', '--auto-add-overlay',
    '--min-sdk-version', '24', '--target-sdk-version', '34'], opt);

  log({ type: 'log', text: 'ecj + d8: compilando o runtime Java…' });
  const srcDir = path.join(work, 'src', ...pkgId.split('.'));
  await fsp.mkdir(srcDir, { recursive: true });
  await fsp.writeFile(path.join(srcDir, 'MainActivity.java'), ACTIVITY(pkgId));
  await run(tc.java, ['-jar', tc.ecj, '-source', '1.8', '-target', '1.8', '-nowarn', '-bootclasspath', tc.androidJar, '-d', 'classes', 'src'], opt);
  const classes = [];
  const walk = async d => { for (const e of await fsp.readdir(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) await walk(f); else if (f.endsWith('.class')) classes.push(f); } };
  await walk(path.join(work, 'classes'));
  await fsp.mkdir(path.join(work, 'dex'), { recursive: true });
  await run(tc.java, ['-cp', tc.d8, 'com.android.tools.r8.D8', '--release', '--min-api', '24', '--lib', tc.androidJar, '--output', 'dex', ...classes], opt);

  log({ type: 'log', text: 'empacotando o jogo no APK…' });
  await fsp.cp(webDir, path.join(work, 'pkg', 'assets', 'game'), { recursive: true });
  await fsp.copyFile(path.join(work, 'dex', 'classes.dex'), path.join(work, 'pkg', 'classes.dex'));
  const zipper = which('zip');
  if (zipper) {
    // media that's already compressed is stored (faster to load, no gain from deflate)
    await run(zipper, ['-qr', '-n', '.png:.jpg:.jpeg:.webp:.mp3:.ogg:.m4a:.mp4:.webm:.glb:.ktx2:.wasm:.woff2', path.join(work, 'base.apk'), 'classes.dex', 'assets'], { ...opt, cwd: path.join(work, 'pkg') });
  } else throw new Error('o comando "zip" é necessário');

  log({ type: 'log', text: 'zipalign + apksigner: alinhando e assinando…' });
  await run(tc.zipalign, ['-p', '-f', '4', 'base.apk', 'aligned.apk'], opt);
  const key = await debugKeystore(log);
  const apk = path.join(outDir, `${name}.apk`);
  await run(tc.java, ['-jar', tc.apksigner, 'sign', '--ks', key.ks, '--ks-pass', `pass:${key.pass}`, '--key-pass', `pass:${key.pass}`, '--ks-key-alias', key.alias,
    '--min-sdk-version', '24', '--out', apk, 'aligned.apk'], opt);
  await run(tc.java, ['-jar', tc.apksigner, 'verify', apk], opt);
  await fsp.rm(work, { recursive: true, force: true });
  await fsp.rm(apk + '.idsig', { force: true });
  log({ type: 'log', text: `android: ${path.basename(apk)} (${mb((await fsp.stat(apk)).size)}) · pacote ${pkgId}` });
  return { apk, package: pkgId };
}

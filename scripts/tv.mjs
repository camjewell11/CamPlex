// Builds Marquee for Android TV (an NVIDIA SHIELD, say): the web build plus tv/web (remote control
// navigation), packed into the WebView app in tv/. Gradle runs in Docker, in the
// cleanyourtv-android-build image (JDK 17, Android SDK 34), so this computer needs no Android tools.
// Build output stays in %LOCALAPPDATA%\marquee-tv, out of OneDrive; the APK goes to dist\.
// Usage: npm run tv
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const work = join(process.env.LOCALAPPDATA || join(root, 'tv'), 'marquee-tv');
const stage = join(work, 'stage');
const web = join(stage, 'assets', 'web');
const res = join(stage, 'res');
const IMAGE = process.env.IMAGE || 'cleanyourtv-android-build';
const VOLUME = process.env.GRADLE_VOLUME || 'cleanyourtv-gradle';

// 1. The web build, then the TV layer on top.
mkdirSync(web, { recursive: true });
execFileSync(process.execPath, [join(root, 'scripts', 'web.mjs'), web], { stdio: 'inherit' });
copyFileSync(join(root, 'tv', 'web', 'tv.js'), join(web, 'tv.js'));
copyFileSync(join(root, 'tv', 'web', 'tv.css'), join(web, 'tv.css'));
for (const f of ['manifest.webmanifest']) rmSync(join(web, f), { force: true });
let html = readFileSync(join(web, 'index.html'), 'utf8');
const before = html;
// 1280 px wide: the desktop layout at 1.5 times the size on a 1080p screen, for viewing from the couch.
html = html.replace(/<meta name="viewport"[^>]*>/, '<meta name="viewport" content="width=1280, user-scalable=no" />');
html = html.replace(/\s*<link rel="manifest"[^>]*>/, '');
html = html.replace(/(<script src="bridge\.js"><\/script>)/, '$1\n    <script src="tv.js"></script>');
html = html.replace(/(<\/head>)/, '  <link rel="stylesheet" href="tv.css" />\n  $1');
if (html === before || !html.includes('tv.js') || !html.includes('tv.css') || !html.includes('width=1280')) throw new Error('index.html did not change as expected');
writeFileSync(join(web, 'index.html'), html);

// 2. The launcher icon and the Android TV home screen banner (320 x 180), from build/icon.png.
rmSync(res, { recursive: true, force: true });
for (const d of ['mipmap-xhdpi', 'mipmap-xxhdpi', 'drawable-xhdpi']) mkdirSync(join(res, d), { recursive: true });
const q = (p) => p.replaceAll("'", "''");
const ps = `
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile('${q(join(root, 'build', 'icon.png'))}')
function Icon($s, $path) {
  $bmp = New-Object System.Drawing.Bitmap $s, $s
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($src, 0, 0, $s, $s)
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}
Icon 96 '${q(join(res, 'mipmap-xhdpi', 'ic_launcher.png'))}'
Icon 144 '${q(join(res, 'mipmap-xxhdpi', 'ic_launcher.png'))}'
$bmp = New-Object System.Drawing.Bitmap 320, 180
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g.Clear([System.Drawing.Color]::FromArgb(255, 5, 6, 10))
$g.DrawImage($src, 24, 42, 96, 96)
$font = New-Object System.Drawing.Font 'Segoe UI Semibold', 30
$g.DrawString('Marquee', $font, [System.Drawing.Brushes]::White, 128, 66)
$bmp.Save('${q(join(res, 'drawable-xhdpi', 'banner.png'))}', [System.Drawing.Imaging.ImageFormat]::Png)
$font.Dispose(); $g.Dispose(); $bmp.Dispose(); $src.Dispose()`;
execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'inherit' });
if (!existsSync(join(res, 'drawable-xhdpi', 'banner.png'))) throw new Error('banner.png was not made');

// 3. Gradle in Docker. The debug signing key lives in the Gradle volume, so every build installs
// over the last one. A new volume means a new key: uninstall Marquee from the TV first then.
const out = join(root, 'dist');
mkdirSync(out, { recursive: true });
const apk = `Marquee-TV-${version}.apk`;
execFileSync(
  'docker',
  [
    'run', '--rm', '--platform', 'linux/amd64',
    '--mount', `type=bind,source=${join(root, 'tv')},target=/project`,
    '--mount', `type=bind,source=${stage},target=/stage,readonly`,
    '--mount', `type=bind,source=${out},target=/out`,
    '-v', `${VOLUME}:/gradle`,
    '-e', 'MARQUEE_TV_BUILD=/tmp/build',
    '-e', 'MARQUEE_TV_STAGE=/stage',
    '-e', 'ANDROID_USER_HOME=/gradle/.android',
    '-w', '/project',
    IMAGE,
    'sh', '-c',
    `sh ./gradlew --no-daemon --console=plain --project-cache-dir /tmp/gradle-project -PmarqueeVersion=${version} assembleRelease && cp /tmp/build/app/outputs/apk/release/app-release.apk /out/${apk}`,
  ],
  { stdio: 'inherit', env: { ...process.env, MSYS_NO_PATHCONV: '1' } },
);
console.log(`tv: ${join(out, apk)}`);

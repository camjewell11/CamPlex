// Builds the web version of Marquee: a static site for a browser, such as Safari on an iPhone.
// It copies renderer/ to the output folder, adds web/bridge.js (the browser stand-in for
// preload.js), a web app manifest, and home screen icons.
// Usage: npm run web [-- <output folder>]   (default C:\MarqueeWeb)
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync, rmSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[2] || 'C:\\MarqueeWeb');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

execFileSync(process.execPath, [join(root, 'scripts', 'vendor.mjs')], { stdio: 'inherit' });

// Empty the folder but keep the folder itself, so a running server and its permissions stay put.
mkdirSync(out, { recursive: true });
for (const name of readdirSync(out)) rmSync(join(out, name), { recursive: true, force: true });
// fs.cpSync crashes Node on some Windows versions, so copy by hand.
function copyDir(from, to) {
  mkdirSync(to, { recursive: true });
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (e.isDirectory()) copyDir(join(from, e.name), join(to, e.name));
    else copyFileSync(join(from, e.name), join(to, e.name));
  }
}
copyDir(join(root, 'renderer'), out);
rmSync(join(out, 'pip.css'), { force: true });

writeFileSync(join(out, 'bridge.js'), readFileSync(join(root, 'web', 'bridge.js'), 'utf8').replaceAll('__VERSION__', version));

// Icons: the app icon drawn on the page background at each size (iOS shows transparency as black).
mkdirSync(join(out, 'icons'), { recursive: true });
const sizes = [180, 192, 512];
const ps = `
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile('${join(root, 'build', 'icon.png').replaceAll("'", "''")}')
foreach ($s in @(${sizes.join(',')})) {
  $bmp = New-Object System.Drawing.Bitmap $s, $s
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.Clear([System.Drawing.Color]::FromArgb(255, 5, 6, 10))
  $g.DrawImage($src, 0, 0, $s, $s)
  $bmp.Save('${join(out, 'icons').replaceAll("'", "''")}\\icon-' + $s + '.png', [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}
$src.Dispose()`;
execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'inherit' });
for (const s of sizes) if (!existsSync(join(out, 'icons', `icon-${s}.png`))) throw new Error(`icon-${s}.png was not made`);

writeFileSync(
  join(out, 'manifest.webmanifest'),
  JSON.stringify(
    {
      name: 'Marquee',
      short_name: 'Marquee',
      start_url: './',
      scope: './',
      display: 'standalone',
      background_color: '#05060a',
      theme_color: '#05060a',
      icons: [
        { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
    },
    null,
    2,
  ),
);

// index.html: the browser has no app: protocol, so the policy allows only this site and https.
const csp =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' blob: data: https:; media-src 'self' blob: https:; connect-src 'self' https:";
let html = readFileSync(join(out, 'index.html'), 'utf8');
const before = html;
html = html.replace(/content="default-src[^"]*"/, `content="${csp}"`);
html = html.replace(
  /(<title>Marquee<\/title>)/,
  [
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />',
    '<meta name="apple-mobile-web-app-capable" content="yes" />',
    '<meta name="mobile-web-app-capable" content="yes" />',
    '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />',
    '<meta name="apple-mobile-web-app-title" content="Marquee" />',
    '<meta name="theme-color" content="#05060a" />',
    '<link rel="apple-touch-icon" href="icons/icon-180.png" />',
    '<link rel="manifest" href="manifest.webmanifest" />',
    '$1',
  ].join('\n    '),
);
html = html.replace(/(<script type="module" src="js\/app\.js"><\/script>)/, '<script src="bridge.js"></script>\n    $1');
if (html === before || !html.includes('bridge.js') || !html.includes('viewport') || html.includes('app:')) throw new Error('index.html did not change as expected');
writeFileSync(join(out, 'index.html'), html);

console.log(`web: Marquee ${version} written to ${out}`);

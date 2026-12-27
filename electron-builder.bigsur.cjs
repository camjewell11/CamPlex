// Legacy macOS build for macOS 11 (Big Sur) and later. Electron 37 is the last release line that
// runs on macOS 11; the regular build needs macOS 13. Intel only: Apple silicon Macs run it
// through Rosetta, and they can use the regular build. Run with `npm run dist:mac-bigsur`.
const { build } = require('./package.json');

module.exports = {
  ...build,
  electronVersion: '37.10.3',
  dmg: { ...build.dmg, artifactName: 'Marquee-${version}-bigsur.${ext}' },
};

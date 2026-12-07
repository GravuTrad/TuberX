const { build } = require('../package.json')
module.exports = {
  ...build,
  directories: { ...build.directories, output: 'release-zip' },
  extraMetadata: { tuberxDistribution: 'zip' },
  artifactName: 'TuberX-Portable-ZIP-${version}-${arch}.${ext}',
  win: { ...build.win, target: [{ target: 'zip', arch: ['x64'] }] },
}

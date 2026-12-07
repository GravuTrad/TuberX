#!/bin/bash
set -euo pipefail
mkdir -p validation
app="$(mktemp -d)/TuberXManifestFixture.app"
trap 'rm -rf "$(dirname "$app")"' EXIT
root="$app/Contents/Resources/bin"
mkdir -p "$app/Contents/MacOS" "$root/yt-dlp"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Fixture</string>
<key>CFBundleIdentifier</key><string>dev.gravtrad.manifestfixture</string>
<key>CFBundleName</key><string>TuberXManifestFixture</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
</dict></plist>
PLIST
cat > "$RUNNER_TEMP/fixture.c" <<'C'
#include <stdio.h>
int main(void) { puts("2026.12.01"); return 0; }
C
clang -arch arm64 "$RUNNER_TEMP/fixture.c" -o "$app/Contents/MacOS/Fixture"
cp "$app/Contents/MacOS/Fixture" "$root/yt-dlp/yt-dlp"
for tool in ffmpeg aria2c deno; do
  printf '#include <stdio.h>\nint main(void){ puts("%s version 1.2.3"); return 0; }\n' "$tool" > "$RUNNER_TEMP/fixture.c"
  if [ "$tool" = deno ]; then
    printf '#include <stdio.h>\nint main(void){ puts("deno 1.2.3"); return 0; }\n' > "$RUNNER_TEMP/fixture.c"
  fi
  clang -arch arm64 "$RUNNER_TEMP/fixture.c" -o "$root/$tool"
done
APP="$app" node <<'JS'
const {join}=require('node:path')
const {readFileSync}=require('node:fs')
const {sealMacManifest,verifySealedMacManifest}=require('./scripts/tool-manifest.cjs')
const sign=require('./scripts/mac-sign.cjs')
const app=process.env.APP
const root=join(app,'Contents','Resources','bin')
;(async()=>{
  sealMacManifest(root)
  const before=JSON.parse(readFileSync(join(root,'tool-manifest.json')))
  await sign({app,identity:'-',identityValidation:false,platform:'darwin',preAutoEntitlements:false,preEmbedProvisioningProfile:false,optionsForFile:()=>({timestamp:'none'})})
  verifySealedMacManifest(root)
  const after=JSON.parse(readFileSync(join(root,'tool-manifest.json')))
  if(Object.keys(after.tools).length!==4) throw Error('missing tool manifest entries')
  console.log('Changed signed digests:',Object.keys(after.tools).filter(k=>before.tools[k].sha256!==after.tools[k].sha256))
  console.log('PASS: final signed digests match all four native fixture tools')
})().catch(e=>{console.error(e);process.exitCode=1})
JS
codesign --verify --deep --strict --verbose=2 "$app" 2>&1 | tee validation/codesign.txt
cp "$root/tool-manifest.json" validation/mac-manifest.json

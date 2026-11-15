import fs from 'node:fs';import crypto from 'node:crypto';import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';import {sourceHash,validateStyles} from './release-utils.mjs';
process.chdir(fileURLToPath(new URL('..',import.meta.url)));
validateStyles('src/app');
const version=JSON.parse(fs.readFileSync('src/app/package.json','utf8')).version;if(!/^\d+\.\d+\.\d+$/.test(version))throw Error('Use a stable numeric release version.');
const hash=sourceHash('src/app');let previous;try{previous=JSON.parse(fs.readFileSync('downloads/release.json','utf8'));}catch{}
if(previous?.version===version&&previous.sourceHash!==hash)throw Error('Bump src/app/package.json before publishing changed desktop code.');
let nsis=fs.readFileSync('installer/Utopia.nsi','utf8');nsis=nsis.replace(/VIProductVersion "[^"]+"/,'VIProductVersion "'+version+'.0"').replace(/("(?:FileVersion|ProductVersion|DisplayVersion)" )"[^"]+"/g,'$1"'+version+'"');fs.writeFileSync('installer/Utopia.nsi',nsis);
execFileSync(process.env.UTOPIA_MAKENSIS||'makensis',['-WX','-V2','Utopia.nsi'],{stdio:'inherit',cwd:'installer'});
execFileSync(process.env.UTOPIA_PYTHON||'python3',['-c',`from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
with ZipFile('downloads/UOS-Windows-Setup.zip','w',ZIP_DEFLATED) as z:
 for root,prefix in [(Path('setup'),''),(Path('src/app'),'app/')]:
  for p in sorted(root.rglob('*')):
   if p.is_file(): z.write(p,prefix+str(p.relative_to(root)))
with ZipFile('downloads/UOS-Chrome-Extension.zip','w',ZIP_DEFLATED) as z:
 root=Path('src/app/chrome-extension')
 for p in sorted(root.rglob('*')):
  if p.is_file(): z.write(p,str(p.relative_to(root)))
`],{stdio:'inherit'});
const exe=fs.readFileSync('downloads/Utopia-Setup.exe');fs.writeFileSync('downloads/release.json',JSON.stringify({version,platform:'win32-x64',bytes:exe.length,sha256:crypto.createHash('sha256').update(exe).digest('hex'),sourceHash:hash},null,2)+'\n');console.log('Packaged Utopia '+version+' and generated its update manifest.');

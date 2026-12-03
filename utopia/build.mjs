import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import crypto from 'node:crypto';
import {sourceHash,validateStyles} from './scripts/release-utils.mjs';
const root=new URL('.',import.meta.url);
const read=p=>fs.readFileSync(new URL(p,root),'utf8');
validateStyles(fileURLToPath(new URL('src/app',root)));
const assets={
 '/':{body:read('src/landing/index.html'),type:'text/html; charset=utf-8'},
 '/index.html':{body:read('src/landing/index.html'),type:'text/html; charset=utf-8'},
 '/hero.jpg':{body:fs.readFileSync(new URL('src/landing/hero.jpg',root)).toString('base64'),encoding:'base64',type:'image/jpeg'},
 '/landing.css':{body:read('src/landing/landing.css'),type:'text/css; charset=utf-8'},
 '/landing.js':{body:read('src/landing/landing.js'),type:'text/javascript; charset=utf-8'},
 '/style.css':{body:read('src/app/style.css'),type:'text/css; charset=utf-8'},
 '/presentation.js':{body:read('src/app/presentation.js'),type:'text/javascript; charset=utf-8'},
 '/adaptive.js':{body:read('src/app/adaptive.js'),type:'text/javascript; charset=utf-8'},
 '/gallery.js':{body:read('src/app/gallery.js'),type:'text/javascript; charset=utf-8'},
 '/renderer.js':{body:read('src/app/renderer.js'),type:'text/javascript; charset=utf-8'},
 '/updates.js':{body:read('src/app/updates.js'),type:'text/javascript; charset=utf-8'},
 '/onboarding.js':{body:read('src/app/onboarding.js'),type:'text/javascript; charset=utf-8'},
 '/dashboard.js':{body:read('src/app/dashboard.js'),type:'text/javascript; charset=utf-8'},
};
for(const name of ['UOS-Windows-Setup.zip','UOS-Chrome-Extension.zip','Utopia-Setup.exe'])assets['/downloads/'+name]={body:fs.readFileSync(new URL('downloads/'+name,root)).toString('base64'),encoding:'base64',filename:name,type:name.endsWith('.exe')?'application/vnd.microsoft.portable-executable':'application/zip'};
const installer=fs.readFileSync(new URL('downloads/Utopia-Setup.exe',root));
const release=JSON.parse(read('downloads/release.json'));
if(release.version!==JSON.parse(read('src/app/package.json')).version||release.sha256!==crypto.createHash('sha256').update(installer).digest('hex')||release.bytes!==installer.length||release.sourceHash!==sourceHash(fileURLToPath(new URL('src/app',root))))throw Error('Package the current release before building the site.');
for(const key of ['/','/index.html'])assets[key].body=assets[key].body.replaceAll('data-version>0.15.1','data-version>'+release.version);
assets['/updates/latest.json']={body:JSON.stringify(release),type:'application/json; charset=utf-8'};
for(const name of fs.readdirSync(new URL('src/app/assets',root))){
 const assetPath=new URL('src/app/assets/'+name,root);if(!fs.statSync(assetPath).isFile())continue;
 const type=name.endsWith('.svg')?'image/svg+xml':name.endsWith('.webp')?'image/webp':name.endsWith('.ttf')?'font/ttf':name.endsWith('.css')?'text/css; charset=utf-8':'text/plain; charset=utf-8';
 const binary=/\.(webp|ttf)$/.test(name);
 const data=fs.readFileSync(assetPath);
 assets['/assets/'+name]={body:data.toString(binary?'base64':'utf8'),type,...(binary?{encoding:'base64'}:{})};
}
fs.rmSync(new URL('dist',root),{recursive:true,force:true});fs.mkdirSync(new URL('dist/server',root),{recursive:true});
fs.writeFileSync(new URL('dist/server/index.js',root),read('src/app/presentation.js')+'\n'+read('src/app/research.mjs').replace("import './presentation.js';",'')+'\n'+read('src/managed-gateway.mjs')+'\nconst ASSETS = '+JSON.stringify(assets)+';\n'+read('src/worker.mjs'));
console.log('Built Utopia with embedded landscape, fonts, interface and Windows downloads.');

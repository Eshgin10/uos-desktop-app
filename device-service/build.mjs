import fs from 'node:fs';fs.mkdirSync('dist/server',{recursive:true});fs.copyFileSync('src/service.mjs','dist/server/index.js');fs.cpSync('drizzle','dist/server/drizzle',{recursive:true});

const fs = require('node:fs/promises');
const path = require('node:path');
const {spawn} = require('node:child_process');

// Setup acknowledges from .onGUIInit, not from the intermediate launcher.
async function launchSetup({installer, installRoot, dir, spawnImpl=spawn, timeoutMs=30000, pollMs=150}) {
  await fs.mkdir(dir, {recursive:true});
  const handshake = await fs.mkdtemp(path.join(dir, 'handoff-'));
  const ready = path.join(handshake, 'ready');
  const failed = path.join(handshake, 'failed');
  let launchError = false;
  try {
    const script = `$ErrorActionPreference="Stop"; try { Start-Process -WindowStyle Normal -FilePath $env:UTOPIA_UPDATE_FILE -ArgumentList ('/UTOPIA_READY="'+$env:UTOPIA_UPDATE_READY+'" /D='+$env:UTOPIA_UPDATE_ROOT) -ErrorAction Stop } catch { [IO.File]::WriteAllText($env:UTOPIA_UPDATE_FAILED,"failed"); exit 1 }`;
    const child = spawnImpl(path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'), ['-NoProfile','-NonInteractive','-Command',script], {
      detached:true, stdio:'ignore', windowsHide:true,
      env:{...process.env, UTOPIA_UPDATE_FILE:installer, UTOPIA_UPDATE_ROOT:installRoot,
        UTOPIA_UPDATE_READY:ready, UTOPIA_UPDATE_FAILED:failed}
    });
    child.on('error', () => { launchError = true; });
    child.on('exit', code => { if (code !== 0) launchError = true; });
    child.unref();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (launchError || await fs.stat(failed).then(()=>true,()=>false))
        throw Error('Setup could not open. Utopia is still running. Please try again or download the latest installer.');
      if (await fs.readFile(ready,'utf8').then(s=>s==='ready',()=>false)) return;
      await new Promise(resolve=>setTimeout(resolve,pollMs));
    }
    throw Error('Setup did not open. Utopia is still running. Check for a Windows prompt, or download and run the latest installer.');
  } finally {
    await fs.rm(handshake,{recursive:true,force:true});
  }
}
module.exports={launchSetup};

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const {launchSetup}=require('../src/app/update-handoff.cjs');
async function run(t,behavior){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'handoff-test-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return {dir,installer:'C:\\Users\\Some Person\\Updates\\Setup.exe',installRoot:'C:\\Users\\Some Person\\Utopia',timeoutMs:100,pollMs:5,spawnImpl:(cmd,args,options)=>{const child=new EventEmitter();child.unref=()=>{};behavior(child,options,args);return child;}};}
test('launcher success alone does not permit quitting',async t=>{const options=await run(t,()=>{});await assert.rejects(launchSetup(options),/Setup did not open/);assert.deepEqual(await fs.readdir(options.dir),[]);});
test('actual installer acknowledgement permits quitting',async t=>{let writing;const options=await run(t,(_,opts)=>{assert.equal(opts.env.UTOPIA_UPDATE_ROOT,'C:\\Users\\Some Person\\Utopia');writing=fs.writeFile(opts.env.UTOPIA_UPDATE_READY,'ready');});await launchSetup(options);await writing;assert.deepEqual(await fs.readdir(options.dir),[]);});
test('spawn errors keep the app open',async t=>{await assert.rejects(launchSetup(await run(t,child=>queueMicrotask(()=>child.emit('error',Error('ENOENT'))))),/Setup could not open/);});
test('Windows launcher failure keeps the app open',async t=>{await assert.rejects(launchSetup(await run(t,(_,opts)=>{fs.writeFile(opts.env.UTOPIA_UPDATE_FAILED,'failed');})),/Setup could not open/);});
test('unrecognized acknowledgement cannot close the app',async t=>{await assert.rejects(launchSetup(await run(t,(_,opts)=>{fs.writeFile(opts.env.UTOPIA_UPDATE_READY,'incorrect');})),/Setup did not open/);});

test('nonzero launcher exit fails promptly rather than waiting for the timeout',async t=>{await assert.rejects(launchSetup(await run(t,child=>queueMicrotask(()=>child.emit('exit',1)))),/Setup could not open/);});
test('setup is explicitly visible and receives an explicit acknowledgement path',async t=>{let writing;const options=await run(t,(_,opts,args)=>{assert.match(args.at(-1),/Start-Process -WindowStyle Normal/);assert.match(args.at(-1),/UTOPIA_READY=/);assert.match(args.at(-1),/\/D=/);writing=fs.writeFile(opts.env.UTOPIA_UPDATE_READY,'ready');});await launchSetup(options);await writing;});

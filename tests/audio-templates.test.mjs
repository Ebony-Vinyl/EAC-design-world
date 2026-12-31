import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rm, stat, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createAudioTemplates, downloadVoiceAsset } from '../src/audio-templates.mjs';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { localVoiceConfiguration } from '../src/local-voice.mjs';
import { KOKORO_ASSETS, KOKORO_VOICES, kokoroPaths, kokoroPreview } from '../src/local-kokoro.mjs';
import { installTestPack } from './fixtures/local-kokoro.mjs';
import { synthesizeVoice } from '../src/media/index.mjs';
const mambo = catalog => catalog.templates.find(template => template.id === 'mambo-zh');
const sha = b => createHash('sha256').update(b).digest('hex');
async function fixture(fn) { const directory = await mkdtemp(join(tmpdir(), 'eac-audio-')); try { return await fn(directory); } finally { await rm(directory,{recursive:true,force:true}); } }
async function done(manager) {
  const until = Date.now()+15000;
  while(Date.now()<until){const state=await manager.catalog('');if(state.installation&&state.installation.status!=='running')return state;await new Promise(r=>setTimeout(r,10));}
  throw new Error('Install deadline exceeded');
}

function options(directory,{fail=false,pause}={}) {
  const bytes=Buffer.from('model-bytes');
  return {dataDir:directory,resolvePython:()=>process.execPath,
    preset:{id:'fixture',assets:[{id:'engine',filename:'engine.zip',url:'https://models.invalid/test',bytes:bytes.length,sha256:sha(bytes),label:'测试资源'}]},
    fetchImpl:async()=>new Response(bytes),
    bootstrap:async({root,signal,phase})=>{
      phase('dependencies','安装测试依赖');
      if(pause)await pause(signal);
      if(fail)throw new Error('fixture bootstrap failed');
      const engineRoot=join(root,'runtime/engine');
      await mkdir(join(engineRoot,'GPT_SoVITS/TTS_infer_pack'),{recursive:true});
      await writeFile(join(engineRoot,'GPT_SoVITS/TTS_infer_pack/TTS.py'),'fixture');
      const profile={schema_version:1,selection:'user_confirmed_sample',voice_id:'mambo-gpt-sovits-v1',engine:{name:'GPT-SoVITS',version:'v2'},models_and_frontend:[],approved_sample:{path:'voice-anchor/sample.wav'}};
      const profilePath=join(root,'profile.json'),profileBytes=JSON.stringify(profile);
      await writeFile(profilePath,profileBytes);
      return {pythonExecutable:process.execPath,engineRoot,voiceRoot:root,profilePath,profileSha256:sha(profileBytes)};
    }};
}

test('verified downloads resume a partial file and reuse cache without network',()=>fixture(async directory=>{
  const bytes=Buffer.from('abcdef0123456789'),asset={filename:'model.bin',url:'https://models.invalid/model',bytes:bytes.length,sha256:sha(bytes),label:'模型'};
  await writeFile(join(directory,'model.bin.part'),bytes.subarray(0,6));
  let calls=0;
  const path=await downloadVoiceAsset(asset,directory,{fetchImpl:async(url,init)=>{
    calls++;assert.equal(init.headers.Range,'bytes=6-');
    return new Response(bytes.subarray(6),{status:206,headers:{'content-range':`bytes 6-${bytes.length-1}/${bytes.length}`}});
  }});
  assert.deepEqual(await readFile(path),bytes);
  await downloadVoiceAsset(asset,directory,{fetchImpl:async()=>{throw new Error('cache should avoid network');}});
  assert.equal(calls,1);
}));

test('corrupt downloads never become published model files',()=>fixture(async directory=>{
  const bytes=Buffer.from('expected');
  const asset={filename:'bad.bin',url:'https://models.invalid/test',bytes:bytes.length,sha256:sha(bytes),label:'模型'};
  await assert.rejects(downloadVoiceAsset(asset,directory,{fetchImpl:async()=>new Response(Buffer.from('tampered'))}),/SHA-256/);
  await assert.rejects(stat(join(directory,'bad.bin')),{code:'ENOENT'});
  await assert.rejects(stat(join(directory,'bad.bin.part')),{code:'ENOENT'});
}));

test('an invalid resume range cannot append bytes to the partial download',()=>fixture(async directory=>{
  const bytes=Buffer.from('abcdef');
  const path=join(directory,'range.bin.part');await writeFile(path,bytes.subarray(0,2));
  await assert.rejects(downloadVoiceAsset({filename:'range.bin',url:'https://models.invalid/test',bytes:bytes.length,sha256:sha(bytes),label:'模型'},directory,
    {fetchImpl:async()=>new Response(bytes.subarray(3),{status:206,headers:{'content-range':'bytes 3-5/6'}})}),/范围不匹配/);
  assert.deepEqual(await readFile(path),bytes.subarray(0,2));
}));

test('missing Python fails before downloading model data',()=>fixture(async directory=>{
  let fetched=false;const config=options(directory);
  const manager=createAudioTemplates({...config,resolvePython:()=>{throw new Error('需要 Python 3.12');},fetchImpl:async()=>{fetched=true;throw new Error('unexpected download');}});
  try {await manager.install();const after=await done(manager);assert.equal(after.installation.status,'failed');assert.match(after.installation.error,/Python 3.12/);assert.equal(fetched,false);}
  finally {await manager.close();}
}));

test('failed final verification preserves existing configuration and removes its temporary file',()=>fixture(async directory=>{
  const config=options(directory),configPath=join(directory,'voice/gpt-sovits.json');
  await mkdir(join(directory,'voice'),{recursive:true});await writeFile(configPath,'{"existing":"preserve"}\n');
  const manager=createAudioTemplates({...config,bootstrap:async args=>({...await config.bootstrap(args),profileSha256:'0'.repeat(64)})});
  try {
    await manager.install();assert.equal((await done(manager)).installation.status,'failed');
    assert.equal(await readFile(configPath,'utf8'),'{"existing":"preserve"}\n');
    assert.deepEqual((await readdir(join(directory,'voice'))).filter(name=>name.endsWith('.tmp')),[]);
  } finally {await manager.close();}
}));

test('installation only publishes configuration after verification and does not choose a default',()=>fixture(async directory=>{
  const manager=createAudioTemplates(options(directory));
  try {
    const before=await manager.catalog('');
    assert.deepEqual(before.templates.map(t=>t.id),['default','kokoro-zf-001','kokoro-zf-004','kokoro-zm-010','kokoro-zm-016','system-original','mambo-zh']);
    assert.equal(mambo(before).installed,false);
    await assert.rejects(manager.assertAvailable('mambo-zh'),/尚未/);
    await manager.install();const after=await done(manager);
    assert.equal(after.installation.status,'completed');assert.equal(mambo(after).installed,true);assert.equal(mambo(after).selected,false);
    assert.equal(mambo(await manager.catalog('mambo-zh')).selected,true);
  } finally { await manager.close(); }
}));

test('failed installation can retry using verified cached resources',()=>fixture(async directory=>{
  const manager=createAudioTemplates(options(directory,{fail:true}));
  try {
    await manager.install();assert.equal((await done(manager)).installation.status,'failed');
    await assert.rejects(stat(join(directory,'voice/gpt-sovits.json')),{code:'ENOENT'});
    await manager.install();const retry=await done(manager);
    assert.equal(retry.installation.status,'failed');assert.match(retry.installation.error,/fixture bootstrap failed/);
    assert.equal((await readFile(join(directory,'voice/downloads/mambo-v1/engine.zip'))).toString(),'model-bytes');
  } finally { await manager.close(); }
}));

test('catalog never pairs a pre-publication configuration read with a later completed installation',()=>fixture(async directory=>{
  const bootstrapStarted=Promise.withResolvers(),finishBootstrap=Promise.withResolvers();
  const catalogRead=Promise.withResolvers(),finishCatalogRead=Promise.withResolvers();
  let holdNextRead=false;
  const manager=createAudioTemplates({...options(directory,{pause:async()=>{bootstrapStarted.resolve();await finishBootstrap.promise;}}),
    readConfiguration:async args=>{
      const config=await localVoiceConfiguration(args).catch(()=>null);
      if(holdNextRead){holdNextRead=false;catalogRead.resolve();await finishCatalogRead.promise;}
      return config;
    }});
  let pending;
  try {
    await manager.install();await bootstrapStarted.promise;
    holdNextRead=true;pending=manager.catalog('');await catalogRead.promise;
    finishBootstrap.resolve();
    const completed=await done(manager);
    assert.equal(completed.installation.status,'completed');assert.equal(mambo(completed).installed,true);
    finishCatalogRead.resolve();
    const beforePublication=await pending;
    assert.equal(mambo(beforePublication).installed,false);
    assert.equal(beforePublication.installation.status,'running');
  } finally {finishBootstrap.resolve();finishCatalogRead.resolve();await pending;await manager.close();}
}));

test('cancelling installation leaves the default configuration unpublished',()=>fixture(async directory=>{
  let started;const ready=new Promise(r=>started=r);
  const manager=createAudioTemplates(options(directory,{pause:signal=>new Promise((resolve,reject)=>{started();signal.addEventListener('abort',()=>reject(signal.reason),{once:true});})}));
  try {
    await manager.install();await ready;manager.cancel();
    assert.equal((await done(manager)).installation.status,'cancelled');
    await assert.rejects(stat(join(directory,'voice/gpt-sovits.json')),{code:'ENOENT'});
  } finally { await manager.close(); }
}));

test('concurrent install requests cannot start duplicate workers',()=>fixture(async directory=>{
  const manager=createAudioTemplates(options(directory));
  try {
    const results=await Promise.allSettled([manager.install(),manager.install()]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal((await done(manager)).installation.status,'completed');
  } finally { await manager.close(); }
}));

test('HTTP templates reject selecting an unavailable voice and reuse existing settings',()=>fixture(async directory=>{
  const engine=await createEngine({dataDir:join(directory,'engine')});
  const app=await startServer({engine,port:0,audioTemplateOptions:options(directory)});
  try {
    const get=async()=>(await fetch(app.url+'/api/audio-templates')).json();
    assert.equal(mambo(await get()).installed,false);
    const request=async action=>fetch(app.url+'/api/audio-templates/mambo-zh/'+action,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
    assert.equal((await request('select')).status,400);
    assert.equal(engine.store.state.settings.ttsVoice,'');
    assert.equal((await request('install')).status,202);await done(app.audioTemplates);
    assert.equal((await request('select')).status,200);assert.equal(engine.store.state.settings.ttsVoice,'mambo-zh');
    assert.equal((await fetch(app.url+'/api/audio-templates/unknown/select',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,404);
  } finally { await app.close();await engine.close(); }
}));

test('one local Kokoro pack supplies four voices, preserves the system default and persists explicit selection', () => fixture(async directory => {
  const engine = await createEngine({ dataDir: directory });
  const paths = kokoroPaths(directory);
  const downloads = [];
  const app = await startServer({ engine, port: 0, audioTemplateOptions: {
    dataDir: directory, resolvePython: () => assert.fail('Kokoro must not require Python'),
    download: async asset => { downloads.push(asset.filename); return 'fixture'; },
    installKokoro: installTestPack,
  } });
  const post = (id, action) => fetch(`${app.url}/api/audio-templates/${id}/${action}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  try {
    const voice = 'kokoro-zm-010';
    await mkdir(join(directory, 'voice/previews'), { recursive: true });
    await writeFile(join(directory, 'voice/previews/default.wav'), 'obsolete system sample');
    assert.equal(await app.audioTemplates.samplePath('default'), null);
    assert.equal((await post(voice, 'select')).status, 400);
    assert.equal((await post(voice, 'preview')).status, 400);
    assert.equal((await post('system-original', 'install')).status, 404);
    assert.equal((await post('kokoro-zf-999', 'install')).status, 404);
    assert.equal(downloads.length, 0);
    assert.equal((await post(voice, 'install')).status, 202);
    const result = await done(app.audioTemplates);
    assert.equal(result.installation.status, 'completed');
    assert.equal(result.installation.pack, 'kokoro');
    assert.equal(result.templates.filter(v => v.pack === 'kokoro' && v.available).length, 4);
    assert.equal(mambo(result).installed, false);
    assert.equal(engine.store.state.settings.ttsVoice, '');
    const system = result.templates.find(item => item.id === 'default');
    assert.equal(system.selected, true);
    assert.equal(system.available, ['win32', 'darwin'].includes(process.platform));
    assert.equal(system.sampleUrl, null);
    assert.equal(await app.audioTemplates.samplePath('default'), null);
    const { sampleUrl } = result.templates.find(item => item.id === 'kokoro-zf-001');
    assert.equal(await (await fetch(app.url + sampleUrl)).text(), 'new sample');
    await post('kokoro-zf-004', 'install');
    assert.deepEqual(downloads, KOKORO_ASSETS.map(a => a.filename));
    const selected = await (await post(voice, 'select')).json();
    assert.deepEqual(selected.templates.filter(v => v.selected).map(v => v.id), [voice]);
    assert.equal(engine.store.state.settings.ttsVoice, voice);
    const capability = async () => (await engine.capabilities()).find(v => v.id === 'voice');
    assert.equal((await capability()).available, true);
    assert.match((await capability()).detail, /云川/);
    const outputPath = join(directory, 'output.wav');
    const resultVoice = await synthesizeVoice({ voice, text: '测试', rate: 5, outputPath }, directory);
    assert.equal(resultVoice.voice.id, voice);
    assert.equal(resultVoice.voice.engine, 'kokoro-local');
    assert.ok(Math.abs(resultVoice.duration - 1 / (0.94 * Math.SQRT2)) < 0.02);
    assert.equal(resultVoice.streams[0].sample_rate, '24000');
    await writeFile(outputPath, 'keep');
    await assert.rejects(synthesizeVoice({ voice, text: 'silent', outputPath }, directory), /未生成有效声音/);
    assert.equal(await readFile(outputPath, 'utf8'), 'keep');
    assert.ok(!(await readdir(directory)).some(name => name.startsWith('.eac-media-')));
    await rm(join(paths.model, 'voices.bin'));
    assert.equal((await capability()).available, false);
    await assert.rejects(synthesizeVoice({ voice, text: '测试', outputPath }, directory), /下载中文音色包/);
    assert.equal(await readFile(outputPath, 'utf8'), 'keep');
  } finally { await app.close(); await engine.close(); }
  const reopened = await createEngine({ dataDir: directory });
  try { assert.equal(reopened.store.state.settings.ttsVoice, 'kokoro-zm-010'); }
  finally { await reopened.close(); }
}));

test('existing Kokoro installs regenerate stale previews without replacing the model, selection or other samples', () => fixture(async directory => {
  const engine = await createEngine({ dataDir: directory });
  const paths = kokoroPaths(directory);
  let downloads = 0;
  const app = await startServer({ engine, port: 0, audioTemplateOptions: {
    dataDir: directory, download: async () => { downloads++; return 'fixture'; }, installKokoro: installTestPack,
  } });
  try {
    const manager = app.audioTemplates;
    await manager.install('kokoro-zf-001');
    assert.equal((await done(manager)).installation.status, 'completed');
    await rm(kokoroPreview(paths, 'kokoro-zf-001'));
    for (const [i, { id }] of KOKORO_VOICES.entries()) {
      await writeFile(join(paths.root, i ? `${id}.wav` : 'sample.wav'), 'obsolete');
      assert.equal((await fetch(`${app.url}/api/audio-templates/${id}/sample`)).status, 404);
    }
    const pack = async () => (await manager.catalog('')).templates.filter(t => t.pack === 'kokoro');
    assert.ok((await pack()).every(t => t.installed && !t.sampleUrl));
    await manager.preview('kokoro-zf-001');
    const deadline = Date.now() + 15000;
    while ((await pack())[0].preview?.status === 'running' && Date.now() < deadline) await new Promise(r => setTimeout(r, 50));
    const [first, ...rest] = await pack();
    assert.equal(first.preview.status, 'completed', first.preview.error);
    const response = await fetch(app.url + first.sampleUrl);
    assert.equal(Buffer.from(await response.arrayBuffer()).toString('ascii', 0, 4), 'RIFF');
    assert.ok(rest.every(t => !t.sampleUrl));
    assert.equal(downloads, KOKORO_ASSETS.length);
    assert.equal(engine.store.state.settings.ttsVoice, '');
  } finally { await app.close(); await engine.close(); }
}));

test('Kokoro cancellation is scoped to its pack and never publishes a partial install', () => fixture(async directory => {
  const started = Promise.withResolvers();
  const manager = createAudioTemplates({ dataDir: directory, resolvePython: () => process.execPath,
    download: async () => 'fixture', installKokoro: async ({ signal }) => {
      started.resolve(signal);
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    } });
  try {
    await manager.install('kokoro-zf-004');
    const signal = await started.promise;
    await assert.rejects(manager.install('kokoro-zm-016'), /正在下载/);
    manager.cancel('mambo-zh');
    assert.equal(signal.aborted, false);
    manager.cancel('kokoro-zm-010');
    assert.equal((await done(manager)).installation.status, 'cancelled');
    await assert.rejects(stat(kokoroPaths(directory).ready), { code: 'ENOENT' });
    assert.ok(!(await readdir(join(directory, 'voice'))).some(name => name.startsWith('.kokoro-')));
  } finally { await manager.close(); }
}));

test('a Chinese script still uses the tuned OS voice after installation, with the original sound available separately', () => fixture(async directory => {
  const manager = createAudioTemplates({ dataDir: directory, download: async () => 'fixture', installKokoro: installTestPack });
  try {
    await manager.install('kokoro-zf-001');
    assert.equal((await done(manager)).installation.status, 'completed');
    assert.equal((await manager.catalog('Custom voice')).customVoice, 'Custom voice');
    const text = '你好，欢迎收听。Welcome to the studio.';
    const speak = voice => synthesizeVoice({ text, voice, outputPath: join(directory, `${voice || 'default'}.wav`) }, directory);
    if (!['win32', 'darwin'].includes(process.platform)) {
      await assert.rejects(speak(), /Windows SAPI or macOS say/);
      return;
    }
    const tuned = await speak(), original = await speak('system-original');
    assert.equal(tuned.voice, undefined);
    assert.equal(original.voice, undefined);
    assert.ok(tuned.hasAudio && original.hasAudio);
    assert.notDeepEqual(await readFile(tuned.path), await readFile(original.path));
  } finally { await manager.close(); }
}));

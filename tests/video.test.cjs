const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const source = name => readFileSync(`${__dirname}/../src/${name}.js`, 'utf8');

test('video labels survive pause and reach history; music keeps the normal route', () => {
  for (const [hostname, expected] of [['www.youtube.com','YOUTUBE'], ['music.youtube.com',undefined],
    ['mirror.test','KINOPUB'], ['rutube.ru','RUTUBE'], ['other.test','VIDEO'], ['vk.com','VK VIDEO']]) {
    const sent = [];
    let now = 1000000;
    const window = { addEventListener(name, fn) { this[name] = fn; } };
    vm.runInNewContext(source('content'), { window, location: { hostname, pathname: '/watch' },
      Date: { now: () => now }, chrome: { runtime: { sendMessage: async msg => sent.push(msg) } } });
    function tick(playing) {
      now += 1000;
      const state = { video:true, kino:hostname==='mirror.test', artist:'Channel', track:'Title', duration:60, playing };
      window.message({source:window, data:{__spoteez:true, state}});
    }
    for (let i=0; i<35; i++) tick(i!==18);
    assert.deepEqual(sent.map(x=>x.type), ['np','stop','np','listen']);
    assert.equal(sent[0].track.video_source, expected);
    assert.equal(sent[3].listen.video_source, expected);
  }
});

test('a Last.fm error cannot block videos or send them via the music route', async () => {
  const storage = { token:'test', queue:[{track:'Audio',played_at:1}, {track:'Movie',video_source:'VIDEO',played_at:2},
    {track:'Legacy',_site:'www.youtube.com',played_at:3}] };
  const local = {get:async () => structuredClone(storage), set:async patch => Object.assign(storage,patch)};
  const listener = { addListener() {} };
  const calls = [];
  const ctx = vm.createContext({Date:{now:()=>4000},chrome:{storage:{local},runtime:{onMessage:listener,onStartup:listener,onInstalled:listener},
    alarms:{onAlarm:listener},tabs:{onRemoved:listener},action:{setBadgeText(){},setBadgeBackgroundColor(){}}},
    fetch: async (url, opts) => {
      calls.push([url.split('/me')[1], JSON.parse(opts.body).listens.map(x=>x.track)]);
      const ok = url.includes('/video/');
      return {ok,status:ok?200:409,json:async()=>ok?{}:{error:'lastfm_auth_required'}};
    }});
  await vm.runInContext(source('background')+'\nflush()',ctx);
  assert.deepEqual(calls, [['/listens',['Audio']],['/video/listens',['Movie','Legacy']]]);
  assert.deepEqual(storage.queue.map(x=>x.track),['Audio']);
});

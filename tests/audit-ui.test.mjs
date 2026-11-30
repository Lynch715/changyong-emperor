import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../src/v2/engine.js';
import * as AI from '../src/v2/ai.js';
import {createActionRunner} from '../src/v2/action-lock.js';
import {AUDIENCE_KEY} from '../src/v2/audience.js';
import {AI_SETTINGS_KEY} from '../src/ai-connection-settings.js';

let moduleId = 0;
const settle = () => new Promise(resolve => setImmediate(resolve));

// 用真实入口与点击分发模拟慢模型及存储故障，不向外部服务发送请求。
async function page({state, fetcher, rejectSave = () => false} = {}, run) {
  const keys = ['document', 'window', 'location', 'localStorage', 'fetch'];
  const prior = Object.fromEntries(keys.map(k => [k, globalThis[k]]));
  const data = new Map([[AUDIENCE_KEY, '{"version":1,"confirmed":true}']]);
  if (state) data.set(E.SAVE_KEY, JSON.stringify(state));
  data.set(AI.OFF_KEY, '1');
  if (fetcher) {
    data.delete(AI.OFF_KEY);
    data.set(AI_SETTINGS_KEY, JSON.stringify({version: 1, mode: 'byok', url: 'https://fixture.invalid',
      key: 'TEST_ONLY_KEY', model: 'fixture', protocol: 'chat-completions', limit: 30}));
  }
  const listeners = {};
  const app = {innerHTML: '', addEventListener(k, f) {listeners[k] = f;}, querySelector() {return null;}};
  const toast = {classList: {add() {}, remove() {}}};
  const storage = {
    getItem: k => data.get(k) ?? null,
    setItem(k, v) {if (k === E.SAVE_KEY && rejectSave()) throw Error('存储已满'); data.set(k, v);},
    removeItem: k => data.delete(k),
  };
  Object.assign(globalThis, {
    document: {getElementById: k => k === 'app' ? app : k === 'toast' ? toast : null,
      querySelector: () => ({content: 'static'}), addEventListener() {}},
    window: {scrollTo() {}}, location: {href: 'http://localhost:5497/'}, localStorage: storage,
    fetch: fetcher || (async () => {throw Error('不应发起模型请求');}),
  });
  const click = (act, extra = {}) => listeners.click({
    target: {closest: () => ({dataset: {act, ...extra}})}, preventDefault() {},
  });
  try {
    await import(`../src/v2/main.js?audit=${++moduleId}`);
    await settle();
    const change = target => listeners.change({target});
    const submit = target => listeners.submit({target, preventDefault() {}});
    await run({app, click, change, submit, storage, data});
  } finally {
    for (const k of keys) {
      if (prior[k] === undefined) delete globalThis[k]; else globalThis[k] = prior[k];
    }
  }
}

test('全面审计：初见首页不重复计算人数，存档失败持续提示且可恢复', async () => {
  let full = true;
  await page({rejectSave: () => full}, async ({app, click, storage}) => {
    click('new');
    assert.match(app.innerHTML, /还有 8 人/);
    assert.match(app.innerHTML, /role="alert"/);
    assert.match(app.innerHTML, /本次进度尚未保存/);
    assert.equal(storage.getItem(E.SAVE_KEY), null);
    click('go', {to: 'settings'});
    assert.match(app.innerHTML, /本次进度尚未保存/);
    full = false;
    click('save-retry');
    assert.doesNotMatch(app.innerHTML, /本次进度尚未保存/);
    assert.equal(E.load(storage).year, 1);
  });
});

test('全面审计：剧情回声等待期间不能重选或切换存档', async () => {
  let release, started = 0;
  const fetcher = async () => {
    started++;
    await new Promise(resolve => {release = resolve;});
    return {ok: true, json: async () => ({choices: [{message: {content: '{"reply":"奴才记下了。"}'}}]})};
  };
  await page({state: E.newGame(123), fetcher}, async ({app, click, storage}) => {
    click('continue'); click('scene'); click('pick', {opt: 'steady'});
    await settle();
    assert.equal(started, 1);
    const chosen = storage.getItem(E.SAVE_KEY);
    click('pick', {opt: 'verify'}); click('title'); click('new');
    assert.equal(storage.getItem(E.SAVE_KEY), chosen);
    assert.match(app.innerHTML, /养心惊梦/);
    release(); await settle(); await settle();
    assert.equal(E.load(storage).done.M01, 'steady');
    assert.equal(started, 1);
  });
});

test('全面审计：旨意回报等待期间不能重开，动态正文只落在原存档', async () => {
  const state = E.newGame(123);
  E.choose(state, 'M01', 'steady');
  state.edicts = [{n: 1, at: 1, due: 1, title: '核账', text: '请户部核账', effects: {court: 1}}];
  state.agenda = ['FU1'];
  let release;
  const fetcher = async () => {
    await new Promise(resolve => {release = resolve;});
    return {ok: true, json: async () => ({choices: [{message: {content: JSON.stringify({
      title: '核账回奏', body: '户部递来了核好的册子。',
      options: [{label: '知道了', effects: {}, reply: '册子已收好。'},
        {label: '再核一遍', effects: {}, reply: '户部领命复核。'}],
    })}}]})};
  };
  await page({state, fetcher}, async ({app, click, storage}) => {
    click('continue'); click('scene'); await settle();
    click('title'); click('new');
    assert.match(app.innerHTML, /回报|核账|正在/);
    release(); await settle(); await settle();
    const saved = E.load(storage);
    assert.equal(saved.done.M01, 'steady');
    assert.ok(saved.dyn.FU1);
  });
});

test('全面审计：人物离场结局按实际人物显示，不误写成另一人在狱中', async () => {
  const state = E.newGame(123);
  Object.assign(state, {year: 2, month: 12, ended: true, agenda: []});
  state.people.C02.met = true;
  state.flags.gone_C02 = true;
  await page({state}, async ({app, click}) => {
    click('continue');
    assert.match(app.innerHTML, /苏培盛已不在身边/);
    assert.doesNotMatch(app.innerHTML, /年羹尧在狱中/);
  });
});

function juneNight() {
  const state = E.newGame(123);
  Object.assign(state, {month: 6, ap: 0, agenda: []});
  Object.assign(state.people.C02, {met: true, aff: 65});
  Object.assign(state.people.C07, {met: true, aff: 48, first: true, firstAt: '1-3', wish: 'later'});
  Object.assign(state.done, {M01: 'steady', 'R07-01': 'warn'});
  state.stats.health = 68;
  return state;
}

test('元年六月夜访：年世兰的生育提示能显示，留空赴约进入《香单》并可月结', async () => {
  await page({state: juneNight()}, async ({app, click, storage}) => {
    click('continue'); click('night');
    assert.match(app.innerHTML, /年世兰\s*<em class="ready">有话想说/);
    click('night-select', {id: 'C07'});
    assert.match(app.innerHTML, /今夜陪着年世兰/);
    assert.match(app.innerHTML, /生育意愿：暂缓。目前不会触发生育/);
    click('night-go', {id: 'C07'});
    assert.match(app.innerHTML, /<h2>香单<\/h2>/);
    click('pick', {opt: 'warm'}); await settle();
    click('scene-next');
    assert.match(app.innerHTML, /元年六月 · 月末/);
    const saved = E.load(storage);
    assert.equal(saved.done['R07-02'], 'warm');
    assert.equal(saved.month, 7);
  });
});

test('元年六月独寝：查看年世兰后可改选独寝，圣躬只加一次并可月结', async () => {
  await page({state: juneNight()}, async ({app, click, storage}) => {
    click('continue'); click('night'); click('night-select', {id: 'C07'}); click('night-select');
    assert.match(app.innerHTML, /今夜去哪里？/);
    click('night-go'); await settle();
    assert.match(app.innerHTML, /<h2>独寝<\/h2>/);
    assert.match(app.innerHTML, /圣躬 \+3/);
    const rested = E.load(storage);
    assert.equal(rested.stats.health, 71);
    assert.equal(rested.night, true);
    assert.equal(E.hasStory(rested, 'C07'), true);
    click('month-end');
    assert.match(app.innerHTML, /元年六月 · 月末/);
    assert.equal(E.load(storage).month, 7);
  });
});

test('等待画面报错时会释放操作锁，后续操作仍能完成', async () => {
  let renderFailed = false, work = 0, saves = 0;
  const busy = [], errors = [];
  const run = createActionRunner({
    onBusy(value) {
      busy.push(value);
      if (value && !renderFailed) {renderFailed = true; throw Error('等待画面出错');}
    },
    onError: error => errors.push(error.message),
    persist: () => saves++,
  });
  const action = () => work++;
  await run(action);
  assert.equal(work, 0);
  assert.equal(saves, 0);
  await run(action);
  assert.equal(work, 1);
  assert.equal(saves, 1);
  assert.deepEqual(busy, [true, false, true, false]);
  assert.deepEqual(errors, ['等待画面出错']);
});

test('新政空名单明确缺少的地方官，试点仍可查看，任命入口不消耗资源', async () => {
  const state = E.newGame(123);
  state.agenda = [];
  await page({state}, async ({app, click, storage}) => {
    click('continue'); click('go', {to: 'edict'});
    const form = app.innerHTML.match(/<form data-act="policy" data-id="huohao">[\s\S]*?<\/form>/)[0];
    assert.match(form, /<option selected>河南<\/option>/);
    assert.match(form, /name="host"[^>]*disabled/);
    assert.match(form, /尚无任职官员/);
    assert.match(form, /请先在人物页任命河南巡抚/);
    assert.match(form, /type="submit" disabled/);
    assert.doesNotMatch(form, /<select[^>]*>\s*<\/select>/);
    const saved = storage.getItem(E.SAVE_KEY);
    click('go', {to: 'people'});
    assert.match(app.innerHTML, /田文镜/);
    assert.equal(storage.getItem(E.SAVE_KEY), saved);
  });
});

test('新政切换试点只联动当前主持人名单，合法人选可提交且只花一次资源', async () => {
  const state = E.newGame(123);
  state.agenda = [];
  E.appointPerson(state, 'C30', 'henan');
  E.appointPerson(state, 'C31', 'zhejiang');
  await page({state}, async ({app, click, change, submit, storage}) => {
    click('continue'); click('go', {to: 'edict'});
    const before = app.innerHTML, cash = state.stats.treasury;
    const form = {dataset: {act: 'policy', id: 'service'}, outerHTML: '',
      host: {value: 'C30'}, pilot: {value: '河南'}};
    const select = {dataset: {policyPilot: ''}, value: '河南', closest: () => form};
    change(select);
    assert.match(form.outerHTML, /value="C30" selected/);
    assert.doesNotMatch(form.outerHTML, /value="C31"/);
    assert.match(form.outerHTML, /<option selected>河南<\/option>/);
    select.value = '浙江'; change(select);
    assert.match(form.outerHTML, /value="C31" selected/);
    assert.doesNotMatch(form.outerHTML, /value="C30"/);
    assert.equal(app.innerHTML, before);
    assert.equal(E.load(storage).ap, state.ap);
    form.pilot.value = '浙江'; form.host.value = 'C31'; submit(form);
    const saved = E.load(storage);
    assert.equal(saved.policies.service.host, 'C31');
    assert.equal(saved.policies.service.pilot, '浙江');
    assert.equal(saved.policies.service.active, true);
    assert.equal(saved.ap, state.ap - 1);
    assert.equal(saved.stats.treasury, cash - 12);
    assert.match(app.innerHTML, /李卫 · 浙江 · 试点中/);
  });
});

test('新政提交空主持人或异地人选时保留原档和资源', async () => {
  const state = E.newGame(123);
  state.agenda = [];
  E.appointPerson(state, 'C31', 'zhejiang');
  await page({state}, async ({click, submit, storage}) => {
    click('continue'); click('go', {to: 'edict'});
    const before = storage.getItem(E.SAVE_KEY);
    for (const host of ['', 'C31']) {
      submit({dataset: {act: 'policy', id: 'huohao'}, host: {value: host}, pilot: {value: '河南'}});
      assert.equal(storage.getItem(E.SAVE_KEY), before);
    }
  });
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('./today.html', import.meta.url), 'utf8');
const coreSource = html.match(/<script id="core">([\s\S]*?)<\/script>/)[1];
const context = vm.createContext({});
vm.runInContext(coreSource, context);
const Core = vm.runInContext('Core', context);

const DATE = '2030-04-05';
const KEY = `mmaTrainer.day.${DATE}`;
const plan = Core.samplePlan;
const morning = new Date(2030, 3, 5, 7, 30, 0);
const evening = new Date(2030, 3, 5, 21, 15, 0);

const plain = (value) => JSON.parse(JSON.stringify(value));
const itemOfKind = (kind) => Core.itemsOf(plan).find((item) => item.target.kind === kind);

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    get length() { return values.size; },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: (key) => { values.delete(key); },
  };
}

const refuse = () => { throw new Error('refused'); };
const storedDay = (storage) => JSON.parse(storage.getItem(KEY));

test('見本の計画は3ブロック、7から9項目、4種類のtargetを持つ', () => {
  const items = Core.itemsOf(plan);
  assert.equal(plan.blocks.length, 3);
  assert.ok(items.length >= 7 && items.length <= 9);
  assert.equal(new Set(items.map(({ id }) => id)).size, items.length);
  assert.deepEqual(
    [...new Set(items.map(({ target }) => target.kind))].sort(),
    ['check', 'measure', 'rounds', 'sets']);
});

test('指示どおりの記録は目標値を実績として保存する', () => {
  const storage = fakeStorage();
  const item = itemOfKind('sets');
  const { sets, reps, loadKg } = item.target;
  const result = Core.record(storage, plan, DATE, item.id, Core.asInstructed(item, morning));
  assert.equal(result.problem, null);
  const day = storedDay(storage);
  assert.deepEqual({ schema: day.schema, planId: day.planId, date: day.date }, { schema: 1, planId: plan.id, date: DATE });
  assert.deepEqual(Object.keys(day.entries), [item.id]);
  const { at, ...entry } = day.entries[item.id];
  assert.deepEqual(entry, { status: 'done', actual: { kind: 'sets', sets, reps, loadKg }, note: '' });
  assert.match(at, /^2030-04-05T07:30:00[+-]\d{2}:\d{2}$/);
  assert.equal(new Date(at).getTime(), morning.getTime());
});

test('計測は指示どおりの既定値を持たず、入れた値だけを保存する', () => {
  const storage = fakeStorage();
  const item = itemOfKind('measure');
  assert.equal(Core.defaultActual(item), null);
  const { entry } = Core.performed(item, { value: '７０．４' }, '', morning);
  Core.record(storage, plan, DATE, item.id, entry);
  assert.deepEqual(storedDay(storage).entries[item.id].actual, { kind: 'measure', value: 70.4 });
});

test('入れた値が不正なら記録を作らず、不正な欄だけを示す', () => {
  const item = itemOfKind('sets');
  const invalid = (texts) => {
    const result = Core.performed(item, { loadKg: '60', reps: '5', sets: '3', ...texts }, '', morning);
    assert.equal(result.entry, undefined);
    return Object.keys(result.errors);
  };
  assert.deepEqual(invalid({ loadKg: '' }), ['loadKg']);
  assert.deepEqual(invalid({ loadKg: '-5' }), ['loadKg']);
  assert.deepEqual(invalid({ reps: '2.5', sets: '0' }), ['reps', 'sets']);
  assert.deepEqual(invalid({ reps: '9'.repeat(400) }), ['reps']);
});

test('増減ボタンは刻み幅で動き、下限で止まり、読めない文字を変えない', () => {
  const [load, reps] = Core.fieldsOf(itemOfKind('sets'));
  assert.equal(Core.stepValue(load, '80', -1), '77.5');
  assert.equal(Core.stepValue(load, '1', -1), '0');
  assert.equal(Core.stepValue(reps, '1', -1), '1');
  assert.equal(Core.stepValue(reps, 'abc', 1), 'abc');
});

test('やらなかった記録には理由が要る', () => {
  const storage = fakeStorage();
  const item = itemOfKind('rounds');
  const blank = Core.skipped('  ', morning);
  assert.equal(blank.entry, undefined);
  assert.deepEqual(Object.keys(blank.errors), ['reason']);
  Core.record(storage, plan, DATE, item.id, Core.skipped('時間がなかった', morning).entry);
  const { at, ...entry } = storedDay(storage).entries[item.id];
  assert.deepEqual(entry, { status: 'skipped', reason: '時間がなかった' });
});

test('同じ記録を繰り返しても保存値は同じである', () => {
  const storage = fakeStorage();
  const item = itemOfKind('check');
  const entry = Core.asInstructed(item, morning);
  Core.record(storage, plan, DATE, item.id, entry);
  const first = storage.getItem(KEY);
  Core.record(storage, plan, DATE, item.id, entry);
  assert.equal(storage.getItem(KEY), first);
});

test('記録し直すと、その項目だけが置き換わる', () => {
  const storage = fakeStorage();
  const squat = itemOfKind('sets');
  const check = itemOfKind('check');
  Core.record(storage, plan, DATE, check.id, Core.asInstructed(check, morning));
  Core.record(storage, plan, DATE, squat.id, Core.skipped('場所がなかった', morning).entry);
  const before = storedDay(storage).entries[check.id];
  const { entry } = Core.performed(squat, { loadKg: '62.5', reps: '4', sets: '2' }, ' 軽くした ', evening);
  Core.record(storage, plan, DATE, squat.id, entry);
  const { entries } = storedDay(storage);
  const { at, ...replaced } = entries[squat.id];
  assert.deepEqual(replaced, {
    status: 'done', actual: { kind: 'sets', loadKg: 62.5, reps: 4, sets: 2 }, note: '軽くした',
  });
  assert.deepEqual(entries[check.id], before);
});

test('未記録に戻すと、その項目の記録だけが消える', () => {
  const storage = fakeStorage();
  const [first, second] = Core.itemsOf(plan);
  for (const item of [first, second]) {
    Core.record(storage, plan, DATE, item.id, Core.skipped('時間がなかった', morning).entry);
  }
  Core.undo(storage, plan, DATE, first.id);
  assert.deepEqual(Object.keys(storedDay(storage).entries), [second.id]);
  const once = storage.getItem(KEY);
  Core.undo(storage, plan, DATE, first.id);
  assert.equal(storage.getItem(KEY), once);
});

test('次の未記録項目は計画の順で決まり、全件を記録するとなくなる', () => {
  const storage = fakeStorage();
  const items = Core.itemsOf(plan);
  const next = () => Core.nextPending(plan, Core.openDay(storage, plan, DATE).entries)?.id ?? null;
  const skip = (item) => Core.record(storage, plan, DATE, item.id, Core.skipped('時間がなかった', morning).entry);
  assert.equal(next(), items[0].id);
  skip(items[1]);
  assert.equal(next(), items[0].id);
  skip(items[0]);
  assert.equal(next(), items[2].id);
  items.slice(2).forEach(skip);
  assert.equal(next(), null);
  Core.undo(storage, plan, DATE, items[4].id);
  assert.equal(next(), items[4].id);
});

test('進み具合は、やった、やらなかった、未記録を分けて数える', () => {
  const storage = fakeStorage();
  const total = Core.itemsOf(plan).length;
  const check = itemOfKind('check');
  const rounds = itemOfKind('rounds');
  const progress = () => plain(Core.progress(plan, Core.openDay(storage, plan, DATE).entries));
  assert.deepEqual(progress(), { total, done: 0, skipped: 0, pending: total });
  Core.record(storage, plan, DATE, check.id, Core.asInstructed(check, morning));
  Core.record(storage, plan, DATE, rounds.id, Core.skipped('体調が悪かった', morning).entry);
  assert.deepEqual(progress(), { total, done: 1, skipped: 1, pending: total - 2 });
});

test('1日分の全項目を記録し、同じ内容を読み戻せる', () => {
  const storage = fakeStorage();
  const expected = {};
  for (const item of Core.itemsOf(plan)) {
    const entry = item.target.kind === 'measure'
      ? Core.performed(item, { value: '70' }, 'メモ "引用" と\n改行', morning).entry
      : Core.asInstructed(item, morning);
    expected[item.id] = plain(entry);
    Core.record(storage, plan, DATE, item.id, entry);
  }
  const reopened = fakeStorage({ [KEY]: storage.getItem(KEY) });
  const day = Core.readDay(reopened, plan, DATE);
  assert.equal(day.problem, null);
  assert.equal(day.raw, storage.getItem(KEY));
  assert.deepEqual(plain(day.record), { schema: 1, planId: plan.id, date: DATE, entries: expected });
});

test('読めない保存値は読めないと報告し、記録と取り消しで上書きしない', () => {
  const item = itemOfKind('check');
  const day = (changes) => JSON.stringify({ schema: 1, planId: plan.id, date: DATE, entries: {}, ...changes });
  const at = '2030-04-05T07:30:00+09:00';
  const unreadable = [
    '{"schema":1,',
    'null',
    day({ schema: 2 }),
    day({ date: '2030-04-06' }),
    day({ entries: { x: { status: 'later', at } } }),
    day({ entries: { x: { status: 'skipped', at } } }),
    day({ entries: { x: { status: 'done', actual: { kind: 'sets', sets: 3 }, note: '', at } } }),
    day({ entries: { x: { status: 'done', actual: { kind: 'constructor' }, note: '', at } } }),
    day({ entries: { 'not-in-plan': { status: 'skipped', reason: '雨', at } } }),
    day({ entries: { [itemOfKind('sets').id]: { status: 'done', actual: { kind: 'measure', value: 70 }, note: '', at } } }),
    day({ entries: { [item.id]: { status: 'skipped', reason: ' ', at } } }),
    day({ entries: { [item.id]: { status: 'skipped', reason: '雨', at: '朝' } } }),
  ];
  for (const raw of unreadable) {
    const storage = fakeStorage({ [KEY]: raw });
    const read = Core.readDay(storage, plan, DATE);
    assert.equal(read.problem, 'unreadable', raw);
    assert.equal(read.raw, raw);
    assert.equal(Core.record(storage, plan, DATE, item.id, Core.asInstructed(item, morning)).problem, 'unreadable');
    assert.equal(Core.undo(storage, plan, DATE, item.id).problem, 'unreadable');
    assert.equal(storage.getItem(KEY), raw);
  }
  const readable = [day({}), day({ entries: { [item.id]: { status: 'skipped', reason: '雨', at } } })];
  for (const raw of readable) {
    assert.equal(Core.readDay(fakeStorage({ [KEY]: raw }), plan, DATE).problem, null, raw);
  }
});

test('別の計画の記録がある日には書き込まない', () => {
  const raw = JSON.stringify({ schema: 1, planId: 'another-plan', date: DATE, entries: {} });
  const storage = fakeStorage({ [KEY]: raw });
  const item = itemOfKind('check');
  assert.equal(Core.readDay(storage, plan, DATE).problem, null);
  assert.equal(Core.record(storage, plan, DATE, item.id, Core.asInstructed(item, morning)).problem, 'other-plan');
  assert.equal(storage.getItem(KEY), raw);
});

test('書き込みを拒む保存先では、保存できないと報告し、前の記録を保つ', () => {
  const storage = fakeStorage();
  const [first, second] = Core.itemsOf(plan);
  Core.record(storage, plan, DATE, first.id, Core.skipped('時間がなかった', morning).entry);
  const before = storage.getItem(KEY);
  const full = { ...storage, setItem: refuse };
  const result = Core.record(full, plan, DATE, second.id, Core.skipped('時間がなかった', morning).entry);
  assert.equal(result.problem, 'no-storage');
  assert.deepEqual(Object.keys(result.entries), [first.id]);
  assert.equal(storage.getItem(KEY), before);
  assert.equal(Core.canSave(full), false);
});

test('値を黙って捨てる保存先と、読み書きを拒む保存先も、保存できないと報告する', () => {
  const item = itemOfKind('check');
  const silent = { ...fakeStorage(), setItem: () => {} };
  const closed = { length: 0, key: refuse, getItem: refuse, setItem: refuse, removeItem: refuse };
  for (const storage of [silent, closed]) {
    assert.equal(Core.canSave(storage), false);
    assert.equal(Core.record(storage, plan, DATE, item.id, Core.asInstructed(item, morning)).problem, 'no-storage');
  }
});

test('保存できるかの確認は、保存先に何も残さない', () => {
  const storage = fakeStorage();
  assert.equal(Core.canSave(storage), true);
  assert.equal(storage.length, 0);
});

test('保存した日を新しい順に並べ、関係のないキーを含めない', () => {
  const storage = fakeStorage({
    'mmaTrainer.day.2030-04-03': '{}',
    unrelated: 'x',
    'mmaTrainer.day.2030-04-05': '{}',
    'mmaTrainer.day.2029-12-31': '{}',
  });
  assert.deepEqual(plain(Core.savedDates(storage)), ['2030-04-05', '2030-04-03', '2029-12-31']);
});

test('今日は端末の現地日付である', () => {
  assert.equal(Core.localDate(new Date(2030, 0, 2, 0, 0, 1)), '2030-01-02');
  assert.equal(Core.localDate(new Date(2030, 0, 2, 23, 59, 59)), '2030-01-02');
});

test('today.htmlは外部と通信する記述を持たない', () => {
  assert.doesNotMatch(html, /https?:\/\//i);
  assert.doesNotMatch(html, /fetch\(/);
  assert.doesNotMatch(html, /XMLHttpRequest/);
});

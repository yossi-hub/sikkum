const test = require('node:test');
const assert = require('node:assert/strict');
const { makeBackend, loadApp, F } = require('./notifications-fixture.cjs');

function makeClasses(specs) {
  const backend = makeBackend();
  const template = backend.data[F.classes][0].fields;
  backend.data[F.classes] = specs.map((spec, index) => ({
    id: 'rec' + String(index + 1).padStart(14, '0'),
    fields: {
      ...template, [F.num]: spec.num, [F.day]: spec.day || '',
      [F.hours]: spec.hours || '', [F.classStudents]: [],
      [F.classStatus]: spec.status || 'In Progress'
    }
  }));
  backend.alice.fields['Classes 5786'] = backend.data[F.classes].map(row => row.id);
  return backend;
}

function start(backend) {
  const app = loadApp(backend);
  app.feature.start();
  return app;
}

function displayedClasses(app, backend) {
  const numbers = new Map(backend.data[F.classes].map(row => [row.id, row.fields[F.num]]));
  return [...app.evaluate('buildPresenceHtml()').matchAll(/id="presblock-([^"]+)"/g)]
    .map(match => numbers.get(match[1]));
}

function isHoursRead(table, params) {
  const fields = new URLSearchParams(params.replace(/^\?/, '')).getAll('fields[]');
  return table === F.classes && fields.length === 1 && fields[0] === F.hours;
}

function delayHours(backend) {
  const original = backend.getAll;
  let enteredResolve, release;
  const entered = new Promise(resolve => { enteredResolve = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  backend.getAll = async (base, table, params = '') => {
    const records = await original(base, table, params);
    if (isHoursRead(table, params)) {
      enteredResolve();
      await gate;
    }
    return records;
  };
  return { entered, release };
}

test('נוכחות affiche les jours puis les heures, dont 28 avant 29, sans réordonner la source', async () => {
  const specs = [
    { num: '29', day: 'Mardi', hours: '11h30–13h30' },
    { num: 'inconnu-1', day: 'à définir', hours: '18:00–20:00' },
    { num: 'lundi-soir', day: 'יום שני', hours: '18:00–20:00' },
    { num: '28', day: ['יוֹם שְׁלִישִׁי'], hours: ['9:30–11:30'] },
    { num: 'dimanche', day: 'Sunday', hours: '08:00–10:00' },
    { num: 'lundi-sans-heure', day: 'Lundi' },
    { num: 'lundi-matin-1', day: [{ name: 'LUNDI' }], hours: [{ name: '09:30–11:30' }] },
    { num: 'inconnu-2', hours: '08:00–10:00' },
    { num: 'lundi-matin-2', day: ['Wednesday', 'Monday'], hours: '9h30 - 11h30' }
  ];
  const backend = makeClasses(specs);
  const app = start(backend);
  assert.equal(await app.evaluate('prefetchClasses()'), true);
  app.evaluate('window.sourceClasses = state.classes');

  assert.deepEqual(displayedClasses(app, backend), [
    'lundi-matin-1', 'lundi-matin-2', 'lundi-soir', 'lundi-sans-heure',
    '28', '29', 'dimanche', 'inconnu-1', 'inconnu-2'
  ]);
  assert.equal(app.evaluate('state.classes === window.sourceClasses'), true);
  assert.deepEqual(JSON.parse(app.evaluate('JSON.stringify(state.classes.map(cls => cls.num))')),
    specs.map(spec => spec.num));
});

test('les classes terminées gardent leur section et suivent aussi le calendrier', async () => {
  const backend = makeClasses([
    { num: 'fin-mardi', day: 'Mardi', hours: '18:00', status: 'Complete' },
    { num: 'active-dimanche', day: 'Dimanche', hours: '10:00' },
    { num: 'fin-lundi-soir', day: 'Monday', hours: '18:00', status: 'Complete' },
    { num: 'fin-lundi-matin', day: 'יום שני', hours: '09:00', status: 'Complete' }
  ]);
  const app = start(backend);
  await app.evaluate('prefetchClasses()');
  assert.deepEqual(displayedClasses(app, backend), [
    'active-dimanche', 'fin-lundi-matin', 'fin-lundi-soir', 'fin-mardi'
  ]);
});

test('une lecture tardive des horaires ne modifie pas les classes d’un autre compte', async () => {
  const backend = makeClasses([{ num: '28', day: 'Mardi', hours: '09:00–11:00' }]);
  const delayed = delayHours(backend);
  const app = start(backend);
  const loading = app.evaluate('prefetchClasses()');
  await delayed.entered;
  app.evaluate('window.previousClasses = state.classes');
  app.feature.reset();
  app.evaluate(`state.teacher = { id: 'other-teacher', name: 'Other', classIds: [] };
    state.classes = [{ id: 'other-class', horaires: '08:15' }];`);
  delayed.release();

  assert.equal(await loading, false);
  assert.equal(app.evaluate('state.classes[0].id'), 'other-class');
  assert.equal(app.evaluate('state.classes[0].horaires'), '08:15');
  assert.equal(app.evaluate('window.previousClasses[0].horaires'), undefined);
});

test('une lecture tardive ne remplace pas des classes rechargées pour le même compte', async () => {
  const backend = makeClasses([{ num: '28', day: 'Mardi', hours: '09:00–11:00' }]);
  const delayed = delayHours(backend);
  const app = start(backend);
  const loading = app.evaluate('prefetchClasses()');
  await delayed.entered;
  app.evaluate(`window.previousClasses = state.classes;
    state.classes = state.classes.map(cls => ({ ...cls, horaires: '08:15' }));`);
  delayed.release();

  assert.equal(await loading, false);
  assert.equal(app.evaluate('state.classes[0].horaires'), '08:15');
  assert.equal(app.evaluate('window.previousClasses[0].horaires'), undefined);
});

test('un échec de lecture des horaires laisse le registre accessible et trié par jour', async () => {
  const backend = makeClasses([
    { num: '29', day: 'Jeudi', hours: '09:00–11:00' },
    { num: '28', day: 'Mardi', hours: '18:00–20:00' }
  ]);
  const original = backend.getAll;
  backend.getAll = async (base, table, params = '') => {
    if (isHoursRead(table, params)) throw new Error('Horaires indisponibles');
    return original(base, table, params);
  };
  const app = start(backend);

  assert.equal(await app.evaluate('prefetchClasses()'), true);
  assert.deepEqual(displayedClasses(app, backend), ['28', '29']);
  assert.equal(backend.writes.length, 0);
});

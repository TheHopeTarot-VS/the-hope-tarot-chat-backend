import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const state = {
  prompt: '',
  options: null,
  output: {},
};

mock.module('../lib/claude.js', {
  exports: {
    askLLM: async (messages, _timeout, options) => {
      state.prompt = messages?.[0]?.content || '';
      state.options = options;
      return JSON.stringify(state.output);
    },
  },
});

const { extractDirectFields } = await import('../lib/intakeResolver.js');

test('resolver uses a strict schema and selects one concern without answering it', { concurrency: false }, async () => {
  state.output = {
    name: 'Deepika',
    dob: '',
    decision: 'multiple_concerns',
    question: 'Mera ghar kab banega?',
    concern: 'property',
    subject: 'user home',
    direction: 'completion timing',
    excluded_concerns: ['relationship reconciliation'],
  };

  const resolved = await extractDirectFields(
    'Mera ghar kab banega, aur Satyam se breakup hua hai, kya woh wapas aayega?',
  );

  assert.equal(resolved.ok, true);
  assert.equal(resolved.authoritative, true);
  assert.equal(resolved.decision, 'multiple_concerns');
  // Verbatim: the customer's exact words are returned, not the model's "?"-added form.
  assert.equal(resolved.question, 'Mera ghar kab banega');
  assert.deepEqual(resolved.excludedConcerns, ['relationship reconciliation']);
  assert.match(state.prompt, /Career kab banega\? Kya chal raha hai mere career mein\?/);
  assert.match(state.options.systemOverride, /never answer the question/i);
  assert.match(state.options.systemOverride, /select the FIRST complete genuine concern/i);
  assert.equal(state.options.jsonSchema.additionalProperties, false);
});

test('authoritative no-question decision cannot be replaced by ad text with a question mark', { concurrency: false }, async () => {
  state.output = {
    name: '',
    dob: '',
    decision: 'no_question',
    question: 'Hello! Can I get more inhaifo on this?P',
    concern: '',
    subject: '',
    direction: '',
    excluded_concerns: [],
  };

  const resolved = await extractDirectFields('Hello! Can I get more inhaifo on this?P');
  assert.equal(resolved.ok, true);
  assert.equal(resolved.decision, 'no_question');
  assert.equal(resolved.question, '');
});

test('a classifier-selected Facebook handle is rejected even when other intake text exists', { concurrency: false }, async () => {
  state.output = {
    name: 'Aarti', dob: '1994-01-05', decision: 'one_concern',
    question: 'Facebook handle :-https://www.facebook.com/sneha.psychic?mibextid=JRoKG',
    concern: 'social media', subject: 'business page', direction: 'facebook',
    excluded_concerns: [],
  };

  const resolved = await extractDirectFields(
    'One Free Question :- marriage life bht kharab chal rhi uska upay btaiye\n' +
    'Facebook handle :-https://www.facebook.com/sneha.psychic?mibextid=JRoKG',
  );

  assert.equal(resolved.decision, 'no_question');
  assert.equal(resolved.question, '');
});

test('a genuine concern after a form label remains verbatim and eligible', { concurrency: false }, async () => {
  state.output = {
    name: 'Aarti', dob: '1994-01-05', decision: 'one_concern',
    question: 'marriage life bht kharab chal rhi uska upay btaiye',
    concern: 'marriage', subject: 'user marriage', direction: 'remedy',
    excluded_concerns: [],
  };

  const resolved = await extractDirectFields(
    'Question... marriage life bht kharab chal rhi uska upay btaiye',
  );

  assert.equal(resolved.decision, 'one_concern');
  assert.equal(resolved.question, 'marriage life bht kharab chal rhi uska upay btaiye');
});

test('intake classification is pinned to the lightweight Haiku model', { concurrency: false }, async () => {
  state.output = {
    name: '', dob: '', decision: 'no_question', question: '', concern: '',
    subject: '', direction: '', excluded_concerns: [],
  };
  const previous = process.env.INTAKE_CLASSIFIER_MODEL;
  delete process.env.INTAKE_CLASSIFIER_MODEL;

  try {
    await extractDirectFields('Hi');
    assert.equal(state.options.model, 'claude-haiku-4-5-20251001');
  } finally {
    if (previous === undefined) delete process.env.INTAKE_CLASSIFIER_MODEL;
    else process.env.INTAKE_CLASSIFIER_MODEL = previous;
  }
});

test('INTAKE_CLASSIFIER_MODEL overrides the classifier model at call time', { concurrency: false }, async () => {
  state.output = {
    name: '', dob: '', decision: 'no_question', question: '', concern: '',
    subject: '', direction: '', excluded_concerns: [],
  };
  const previous = process.env.INTAKE_CLASSIFIER_MODEL;
  process.env.INTAKE_CLASSIFIER_MODEL = 'claude-haiku-4-5';

  try {
    await extractDirectFields('Hi');
    assert.equal(state.options.model, 'claude-haiku-4-5');
  } finally {
    if (previous === undefined) delete process.env.INTAKE_CLASSIFIER_MODEL;
    else process.env.INTAKE_CLASSIFIER_MODEL = previous;
  }
});

test('the returned question is the customer\'s verbatim text, not the model\'s reformat', { concurrency: false }, async () => {
  // Model reformats: capitalises and adds a "?" the customer never typed.
  state.output = {
    name: '', dob: '', decision: 'one_concern',
    question: 'Meri Shadi Kab Hogi?',
    concern: 'marriage', subject: 'user marriage', direction: 'timing', excluded_concerns: [],
  };
  const resolved = await extractDirectFields('meri shadi kab hogi');
  assert.equal(resolved.question, 'meri shadi kab hogi'); // exact original span, no added "?"
});

test('a merged/rephrased model question falls back to the customer\'s own sentence', { concurrency: false }, async () => {
  // Model MERGES two of the customer's sentences into new wording not present verbatim.
  state.output = {
    name: '', dob: '', decision: 'one_concern',
    question: 'career kab banega and what is going on in my career',
    concern: 'career', subject: 'user career', direction: 'timing', excluded_concerns: [],
  };
  const resolved = await extractDirectFields('Career kab banega? Kya chal raha hai mere career mein?');
  // Never the synthetic merge — one of the customer's actual sentences, exactly as written.
  assert.ok(
    ['Career kab banega?', 'Kya chal raha hai mere career mein?'].includes(resolved.question),
    `expected a verbatim customer sentence, got: ${resolved.question}`,
  );
});

test('punctuated greeting returned by the resolver is rejected deterministically', { concurrency: false }, async () => {
  state.output = {
    name: '', dob: '', decision: 'one_concern', question: '?Hii', concern: '',
    subject: '', direction: '', excluded_concerns: [],
  };

  const resolved = await extractDirectFields('?Hii');
  assert.equal(resolved.decision, 'no_question');
  assert.equal(resolved.question, '');
  assert.match(state.options.systemOverride, /question mark is punctuation/i);
});

test('authoritative service classification stays no_question even when concern labels are populated', { concurrency: false }, async () => {
  state.output = {
    name: '', dob: '', decision: 'no_question', question: '',
    concern: 'career', subject: 'user career', direction: 'future outlook',
    excluded_concerns: [],
  };

  const resolved = await extractDirectFields('Do you offer online consultations?');

  assert.equal(resolved.authoritative, true);
  assert.equal(resolved.decision, 'no_question');
  assert.equal(resolved.question, '');
  assert.equal(resolved.concern, '');
  assert.equal(resolved.direction, '');
});

test('a soft genuine concern selected by Haiku is preserved without keyword reclassification', { concurrency: false }, async () => {
  state.output = {
    name: '', dob: '', decision: 'one_concern',
    question: 'careear kaisa rahay ga', concern: 'career',
    subject: 'user career', direction: 'future outlook', excluded_concerns: [],
  };

  const resolved = await extractDirectFields(
    'Do you offer online consultations?\nJaideep 30.12.2002 careear kaisa rahay ga',
  );

  assert.equal(resolved.decision, 'one_concern');
  assert.equal(resolved.question, 'careear kaisa rahay ga');
  assert.equal(resolved.concern, 'career');
});

test('missing structured decision fails closed instead of enabling a raw fallback', { concurrency: false }, async () => {
  state.output = {
    name: '', dob: '', question: 'Do you offer online consultations?',
    concern: '', subject: '', direction: '', excluded_concerns: [],
  };

  const resolved = await extractDirectFields('Do you offer online consultations?');

  assert.equal(resolved.ok, false);
  assert.equal(resolved.decision, 'resolver_failed');
  assert.equal(resolved.question, '');
});

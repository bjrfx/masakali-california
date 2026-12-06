/**
 * Loads the menu-slug helpers out of server.js and runs them in a sandbox.
 * Requiring server.js would listen and open the production database pool.
 *
 * Run: node --test test/menu-legacy-slug-redirect.test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

function extractFunction(name) {
  const needle = `function ${name}(`;
  const start = src.indexOf(needle);
  assert.notStrictEqual(start, -1, `missing function ${name}`);
  const brace = src.indexOf('{', start);
  let depth = 0;
  for (let i = brace; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

const helperNames = [
  'slugifySeoName',
  'extractMenuItemIdFromPath',
  'menuSlugSegmentFromPath',
  'findUniqueMenuItemBySlug',
  'legacyMenuSlugRedirectPath',
  'resolveMenuItemRequest',
];

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(
  `${helperNames.map(extractFunction).join('\n')}\n${helperNames.map((name) => `this.${name} = ${name};`).join('\n')}`,
  sandbox
);

const {
  slugifySeoName,
  extractMenuItemIdFromPath,
  findUniqueMenuItemBySlug,
  legacyMenuSlugRedirectPath,
  resolveMenuItemRequest,
} = sandbox;

// Helpers run in a vm, so returned objects do not share this realm's prototypes.
function same(actual, expected) {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(actual)), expected);
}

// Names and ids confirmed from the public Clover menu (source clover_cache).
const LIVE_DISHES = [
  { slug: 'j-dal-tadka', name: 'J - Dal Tadka', id: 'B1K65JE6BXWWE' },
  { slug: 'j-okra-masala', name: 'J- Okra Masala', id: 'BGNC9JXPGRCBC' },
  { slug: 'v-herbs-and-garlic-rice', name: 'V-Herbs and Garlic Rice', id: 'WF3379TC3DGA8' },
  { slug: 'v-kashmiri-pulao', name: 'V-Kashmiri Pulao', id: 'JM1FPT8E0FA2E' },
  { slug: 'v-peas-pulao', name: 'V-Peas Pulao', id: '0JEMJW6C8EJW0' },
  { slug: 'v-jeera-rice', name: 'V-Jeera Rice', id: 'SC66VP9KV7XS4' },
];

const BIRYANI = [
  { id: 'YZ7DETC2MZY46', name: 'Butter chicken Biryani' },
  { id: 'P7FW1C9399DHR', name: 'Butter Chicken Biryani' },
];

const catalog = [
  ...LIVE_DISHES.map(({ id, name }) => ({ id, name })),
  ...BIRYANI,
  { id: 'H3FEG7XXG0JZW', name: 'V-Dal Tadka' },
];

test('slugifySeoName matches the sitemap slug for the legacy dish names', () => {
  for (const dish of LIVE_DISHES) {
    assert.strictEqual(slugifySeoName(dish.name), dish.slug);
  }
  assert.strictEqual(slugifySeoName('Butter Chicken Biryani'), 'butter-chicken-biryani');
  assert.strictEqual(slugifySeoName('Butter chicken Biryani'), 'butter-chicken-biryani');
});

test('name-only paths are misread as an id, then redirect when the slug is unique', () => {
  for (const dish of LIVE_DISHES) {
    const pathname = `/menu/${dish.slug}`;
    assert.notStrictEqual(extractMenuItemIdFromPath(pathname), dish.id);
    assert.strictEqual(
      legacyMenuSlugRedirectPath(pathname, catalog),
      `/menu/${dish.slug}-${dish.id}`
    );
    same(resolveMenuItemRequest(pathname, false, catalog), {
      action: 'redirect',
      target: `/menu/${dish.slug}-${dish.id}`,
    });
  }
});

test('a real id-suffixed URL stays on the SPA even if the database cannot be checked', () => {
  const pathname = '/menu/j-dal-tadka-B1K65JE6BXWWE';
  assert.strictEqual(extractMenuItemIdFromPath(pathname), 'B1K65JE6BXWWE');
  same(resolveMenuItemRequest(pathname, true, catalog), { action: 'spa' });
  same(resolveMenuItemRequest(pathname, null, null), { action: 'spa' });
  assert.strictEqual(legacyMenuSlugRedirectPath(pathname, catalog), '');
});

test('ambiguous and unknown slugs stay not-found, including when lookup data is missing', () => {
  assert.strictEqual(findUniqueMenuItemBySlug(catalog, 'butter-chicken-biryani'), null);
  same(resolveMenuItemRequest('/menu/butter-chicken-biryani', false, catalog), { action: 'notfound' });
  same(resolveMenuItemRequest('/menu/not-a-dish', false, catalog), { action: 'notfound' });
  same(resolveMenuItemRequest('/menu/j-dal-tadka', false, null), { action: 'notfound' });
  same(resolveMenuItemRequest('/menu/j-dal-tadka', false, []), { action: 'notfound' });
});

test('the same id from menu_items and clover_menu_cache counts once', () => {
  const duplicated = [
    { id: 'B1K65JE6BXWWE', name: 'J - Dal Tadka' },
    { id: 'B1K65JE6BXWWE', name: 'J - Dal Tadka' },
  ];
  same(findUniqueMenuItemBySlug(duplicated, 'j-dal-tadka'), {
    id: 'B1K65JE6BXWWE',
    name: 'J - Dal Tadka',
  });
});

test('a second distinct id for the same slug suppresses the redirect', () => {
  const ambiguous = [
    { id: 'B1K65JE6BXWWE', name: 'J - Dal Tadka' },
    { id: 'OTHERID123456', name: 'J - Dal Tadka' },
  ];
  assert.strictEqual(findUniqueMenuItemBySlug(ambiguous, 'j-dal-tadka'), null);
});

test('slug lookup uses the same menu sources as the sitemap and does not change sitemap SQL', () => {
  const loader = extractFunction('loadPublicMenuItemsForSlugLookup');
  assert.match(loader, /SELECT id, name FROM menu_items WHERE is_available IS NULL OR is_available = 1 LIMIT 5000/);
  assert.match(loader, /SELECT payload FROM clover_menu_cache/);
  const sitemapStart = src.indexOf("app.get('/sitemap.xml'");
  const sitemapEnd = src.indexOf("app.use(express.static");
  const sitemap = src.slice(sitemapStart, sitemapEnd);
  assert.match(sitemap, /SELECT id, name, updated_at FROM menu_items/);
  assert.doesNotMatch(sitemap, /legacyMenuSlugRedirectPath|findUniqueMenuItemBySlug/);
});

test('the catch-all 301s only after the id check fails', () => {
  const start = src.indexOf("if (pathname.startsWith('/menu/'))");
  const end = src.indexOf('if (isKnownSpaRoute(pathname))');
  const block = src.slice(start, end);
  assert.ok(block.indexOf('publicMenuItemExists') !== -1);
  assert.ok(block.indexOf('itemExists !== false') < block.indexOf('loadPublicMenuItemsForSlugLookup'));
  assert.ok(block.indexOf("decision.action === 'spa'") < block.indexOf('res.redirect(301'));
  assert.ok(block.indexOf('res.redirect(301') < block.indexOf('sendSpaNotFound'));
});

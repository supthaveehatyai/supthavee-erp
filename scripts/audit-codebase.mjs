import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const root = process.cwd();
const out = [];

out.push('====================================================================');
out.push('SUPTHAVEE ERP SUPERAPP - CODEBASE ARCHITECTURE AUDIT');
out.push(`Generated At: ${new Date().toISOString()}`);
out.push('====================================================================');
out.push('');

let branch = 'main';
try { branch = execSync('git rev-parse --abbrev-ref HEAD', { encoding: 'utf8' }).trim(); } catch {}
out.push(`[1] GIT STATUS & RECENT COMMITS (Branch: ${branch})`);
try {
  const status = execSync('git status --short', { encoding: 'utf8' }).trim();
  if (status) out.push(status);
  const log = execSync('git log -n 12 --oneline', { encoding: 'utf8' }).trim();
  if (log) out.push(log);
} catch {}
out.push('');

out.push('[2] PACKAGE.JSON (Scripts & Dependencies)');
const pkgRaw = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
out.push(JSON.stringify({
  name: pkgRaw.name,
  scripts: pkgRaw.scripts,
  dependencies: pkgRaw.dependencies,
  devDependencies: pkgRaw.devDependencies,
}, null, 2));
out.push('');

const scanRoots = ['app', 'components', 'lib', 'types', 'utils', 'supabase'];
const allFiles = [];
function walk(dir) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) return;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === '.git') continue;
    const rel = path.posix.join(dir.replace(/\\/g, '/'), entry.name);
    if (entry.isDirectory()) walk(rel);
    else allFiles.push(rel);
  }
}
scanRoots.forEach(walk);
allFiles.sort((a, b) => a.localeCompare(b));

out.push(`[3] PROJECT FILE TREE (${allFiles.length} source files)`);
allFiles.forEach((f) => out.push(`  ${f}`));
out.push('');

const SCHEMAS = ['public', 'holding', 'fnb', 'prop', 'agri'];
const uniqueRpcs = new Set();

function collectRpcs(content) {
  const found = new Set();
  const schemaRpc = /\.schema\(\s*['"](public|holding|fnb|prop|agri)['"]\)[\s\S]{0,160}?\.rpc\(\s*['"]([A-Za-z0-9_]+)['"]/g;
  for (const match of content.matchAll(schemaRpc)) found.add(`${match[1]}.${match[2]}`);
  for (const match of content.matchAll(/callFnbRpc\(\s*['"]([A-Za-z0-9_]+)['"]/g)) found.add(`fnb.${match[1]}`);
  for (const match of content.matchAll(/(?:^|[^.])\.rpc\(\s*['"]([A-Za-z0-9_]+)['"]/g)) {
    const name = match[1];
    const already = SCHEMAS.some((schema) => found.has(`${schema}.${name}`));
    if (!already) found.add(`public.${name}`);
  }
  return [...found];
}

out.push('[4] ROUTES, API HANDLERS, SERVER ACTIONS & SUPABASE RPC CALLS');
const codeFiles = allFiles.filter((f) => /\.(ts|tsx)$/.test(f) && !f.startsWith('types/'));
const apiRoutes = [];

for (const f of codeFiles) {
  const content = fs.readFileSync(path.join(root, f), 'utf8');
  const isUseServer = /^\s*['"]use server['"]/m.test(content);
  const isRouteOrPage = /(^|\/)(page|layout|route)\.(tsx|ts)$/.test(f);
  const isApiRoute = /^app\/api\/(?:.*\/)?route\.(tsx|ts)$/.test(f);
  const httpVerbs = isApiRoute
    ? [...content.matchAll(/export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)/g)].map((m) => m[1])
    : [];

  const exportedFns = [...content.matchAll(/export\s+async\s+function\s+([A-Za-z0-9_]+)/g)].map((m) => m[1]);
  const rpcs = collectRpcs(content);
  rpcs.forEach((rpc) => uniqueRpcs.add(rpc));
  if (isApiRoute) apiRoutes.push({ file: f, verbs: httpVerbs, rpcs });

  if (isUseServer || isRouteOrPage || rpcs.length > 0) {
    const tags = [isUseServer ? 'USE SERVER' : '', isApiRoute ? 'API ROUTE' : ''].filter(Boolean).join(', ');
    out.push(`- ${f}${tags ? ` [${tags}]` : ''}`);
    if (httpVerbs.length > 0) out.push(`    http: ${httpVerbs.join(', ')}`);
    if (exportedFns.length > 0) out.push(`    exported async fns: ${exportedFns.join(', ')}`);
    if (rpcs.length > 0) out.push(`    rpc: ${rpcs.join(', ')}`);
  }
}
out.push('');

out.push(`[4b] API ROUTE HANDLERS (${apiRoutes.length})`);
apiRoutes.forEach((route) => {
  out.push(`- ${route.file}${route.verbs.length ? ` [${route.verbs.join(', ')}]` : ''}`);
  if (route.rpcs.length > 0) out.push(`    rpc: ${route.rpcs.join(', ')}`);
});
out.push('');

const sortedRpcs = [...uniqueRpcs].sort((a, b) => a.localeCompare(b));
out.push(`[5] UNIQUE SUPABASE RPCs BY SCHEMA (${sortedRpcs.length})`);
for (const schema of SCHEMAS) {
  const names = sortedRpcs.filter((rpc) => rpc.startsWith(`${schema}.`));
  out.push(`  ${schema} (${names.length})`);
  names.forEach((rpc) => out.push(`    - ${rpc}`));
}
out.push('');

const forbidden = /SECRET|SERVICE_ROLE|TOKEN|PASSWORD/i;
const safeLines = out.filter((line) => !forbidden.test(line));
fs.writeFileSync(path.join(root, 'supthavee-codebase-audit.txt'), safeLines.join('\n'), 'utf8');
console.log(`Done: supthavee-codebase-audit.txt (${allFiles.length} files, ${sortedRpcs.length} RPCs)`);

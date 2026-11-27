import { OWNER_RE, normalizeDomain, cloudAlias, HEX256_RE, previewName, fromBase64, hex, privateKey, signEnvelope, type KeyFile } from '@permahub/shared';
const api = import.meta.env.PUBLIC_API_URL || 'https://api.permahub.click';
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let key: KeyFile | null = null, currentOwner = '', currentRepo = '', rootTree = '', generation = 0;
function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] { const node = document.createElement(tag); node.textContent = text; node.className = className; return node; }
function notice(message: string, error = false): void { const node = $('notice'); node.textContent = message; node.hidden = false; node.dataset.error = String(error); }
async function request(path: string, body?: unknown): Promise<any> {
  const response = await fetch(new URL(path, api), { ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(120_000) });
  const data = await response.json(); if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status})`); return data;
}
async function mutate(action: string, path: string, payload: Record<string, unknown>): Promise<void> {
  if (!key) { $<HTMLDialogElement>('identity-dialog').showModal(); throw new Error('Load your signing key before making changes'); }
  if (`ed25519:${key.public_key}` !== currentOwner) throw new Error('The signing key does not match the owner being explored');
  await request(path, await signEnvelope(key, action, path, payload));
}
async function busy(button: HTMLButtonElement | null, work: () => Promise<void>): Promise<void> { if (button) button.disabled = true; try { await work(); } catch (e) { notice(e instanceof Error ? e.message : String(e), true); } finally { if (button) button.disabled = false; } }
function empty(id: string, message: string): void { const node = $(id); node.className = 'panel empty'; node.replaceChildren(element('p', message)); }
const tabContent: Record<string, [string, string, string]> = { bucket: ['Bucket Explorer', 'Code that stays.', 'Your repositories, branches, and history. Stored for the long run.'], deployments: ['Deployments', 'Ship once. Stay live.', 'Every release, permanently addressable. Move forward or roll back.'], flashns: ['FlashNS', 'Permanent content. Human names.', 'Manage production addresses and short-lived branch previews.'] };
document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(button => button.addEventListener('click', () => {
  const active = button.dataset.tab!;
  for (const tab of Object.keys(tabContent)) $(tab).hidden = tab !== active;
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(b => { b.classList.toggle('selected', b === button); b.setAttribute('aria-pressed', String(b === button)); });
  const [breadcrumb, title, description] = tabContent[active]!; $('breadcrumb').textContent = breadcrumb; $('page-title').textContent = title; $('page-description').textContent = description;
}));
async function refresh(): Promise<void> {
  const o = $<HTMLInputElement>('owner').value.trim(); if (!OWNER_RE.test(o)) throw new Error('Enter a valid ed25519 owner identity');
  currentOwner = o; currentRepo = ''; $('repo-detail').hidden = true; const turn = ++generation;
  const results = await Promise.allSettled([request(`/api/v1/bucket/${o}/repos`), request(`/api/v1/deploy/${o}`), request(`/api/v1/flashns/${o}`)]);
  if (turn !== generation) return;
  const ids = ['repositories', 'deployment-list', 'domain-list']; const render = [renderRepos, renderDeployments, renderDomains];
  let failures = 0;
  results.forEach((result, i) => { if (result.status === 'fulfilled') render[i]!(result.value); else { failures++; empty(ids[i]!, result.reason instanceof Error ? result.reason.message : 'Unable to load records'); } });
  notice(failures ? `Loaded owner with ${failures} unavailable service${failures > 1 ? 's' : ''}. See the affected panels for details.` : 'Owner loaded. Public data is available without a signing key.', failures > 0);
}
$('owner-form').addEventListener('submit', e => { e.preventDefault(); void busy((e as SubmitEvent).submitter as HTMLButtonElement, refresh); });
function renderRepos(data: { repos: string[] }): void {
  if (!data.repos.length) { empty('repositories', 'No repositories found for this owner. Push a repository with git-remote-permahub to create one.'); return; }
  const list = $('repositories'); list.className = 'panel'; list.replaceChildren();
  for (const repo of data.repos) {
    const button = element('button', '', 'row'); const name = element('strong', repo); const detail = element('code', 'Explore repository →'); button.append(name, detail);
    button.addEventListener('click', () => void busy(button, () => openRepo(repo))); list.append(button);
  }
}
async function openRepo(repo: string): Promise<void> {
  const owner = currentOwner, snapshot = await request(`/api/v1/bucket/${owner}/${repo}/refs`);
  if (owner !== currentOwner) return;
  currentRepo = repo; $('repo-title').textContent = repo; $('repo-detail').hidden = false;
  const select = $<HTMLSelectElement>('ref-select'); select.replaceChildren();
  for (const [name, sha] of Object.entries(snapshot.refs as Record<string, string>)) { const option = element('option', name); option.value = sha; select.append(option); if (snapshot.head === name) option.selected = true; }
  if (!select.options.length) { $('commits').textContent = 'This repository has no refs.'; $('tree').replaceChildren(); $('file-content').hidden = true; return; }
  await loadRef(select.value);
}
$<HTMLSelectElement>('ref-select').addEventListener('change', e => void busy(null, () => loadRef((e.target as HTMLSelectElement).value)));
async function gitObject(sha: string): Promise<any> { return request(`/api/v1/bucket/objects/${sha}?format=json`); }
async function loadRef(sha: string): Promise<void> {
  const repo = currentRepo, owner = currentOwner, commits = $('commits'); commits.replaceChildren(); $('tree').replaceChildren(); $('file-content').hidden = true;
  let object = await gitObject(sha), depth = 0;
  while (object.type === 'tag') { if (++depth > 16) throw new Error('Annotated tag nesting is too deep'); const target = /^object ([0-9a-f]{40})$/m.exec(object.text)?.[1]; if (!target) throw new Error('Invalid annotated tag'); object = await gitObject(target); }
  if (object.type === 'tree') { rootTree = object.git_sha1; await loadTree(rootTree, ''); return; }
  if (object.type === 'blob') { showBlob(object); return; }
  if (object.type !== 'commit') throw new Error('Unsupported reference object');
  rootTree = /^tree ([0-9a-f]{40})$/m.exec(object.text)?.[1] ?? '';
  const tree = rootTree;
  for (let i = 0; i < 20 && object; i++) {
    if (owner !== currentOwner || repo !== currentRepo) return;
    const [headers, ...message] = (object.text as string).split('\n\n'); const item = element('div', '', 'commit'); item.append(element('span', message.join('\n\n').trim().split('\n')[0] || '(empty commit message)'));
    const author = /^author (.+) <[^>]*> ([0-9]+) [+-][0-9]{4}$/m.exec(headers!);
    item.append(element('small', `${object.git_sha1.slice(0, 10)} · ${author?.[1] ?? 'Unknown author'}${author ? ` · ${new Date(Number(author[2]) * 1000).toLocaleDateString()}` : ''}`)); commits.append(item);
    const parent = /^parent ([0-9a-f]{40})$/m.exec(headers!)?.[1]; object = parent ? await gitObject(parent) : null;
    if (i === 19 && parent) { const more = element('button', 'Load older commits', 'button quiet'); more.addEventListener('click', () => void busy(more, () => loadRef(parent))); commits.append(more); }
  }
  if (tree) await loadTree(tree, '');
}
async function loadTree(sha: string, path: string): Promise<void> {
  const object = await gitObject(sha); if (object.type !== 'tree') throw new Error('Expected a Git tree');
  const list = $('tree'); list.replaceChildren(); $('file-content').hidden = true; $('tree-title').textContent = path || 'Files'; $('tree-up').hidden = !path;
  for (const entry of object.entries as { mode: string; name: string; sha: string }[]) {
    const dir = entry.mode === '40000', submodule = entry.mode === '160000'; const button = element('button', `${dir ? '/' : submodule ? '@' : '·'} ${entry.name}${dir ? '/' : ''}`, 'tree-item'); button.disabled = submodule;
    button.addEventListener('click', () => void busy(button, async () => { if (dir) await loadTree(entry.sha, `${path}${entry.name}/`); else { const blob = await gitObject(entry.sha); showBlob(blob); } })); list.append(button);
  }
}
function showBlob(object: { type: string; base64?: string }): void {
  if (object.type !== 'blob' || object.base64 === undefined) throw new Error('Expected file contents');
  const data = fromBase64(object.base64), pre = $('file-content'); pre.hidden = false;
  try { if (data.includes(0)) throw new Error('Binary'); pre.textContent = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { pre.textContent = `Binary file · ${data.length.toLocaleString()} bytes`; }
}
$('tree-up').addEventListener('click', () => void busy(null, () => loadTree(rootTree, '')));
interface Deployment { id: number; project: string; branch: string; manifest_tx_id: string; created_at: number }
function renderDeployments(data: { projects: { project: string; active: Deployment[]; history: Deployment[] }[] }): void {
  if (!data.projects.length) { empty('deployment-list', 'No deployments found. Deploy a directory containing index.html with the Permahub CLI.'); return; }
  const list = $('deployment-list'); list.className = 'panel'; list.replaceChildren();
  for (const project of data.projects) {
    const group = element('div', '', 'deployment-project'); group.append(element('h3', project.project));
    for (const release of project.history) {
      const active = project.active.some(a => a.id === release.id), row = element('div', '', 'row'), details = element('div');
      details.append(element('strong', release.branch), element('small', new Date(release.created_at * 1000).toLocaleString()), element('code', release.manifest_tx_id)); row.append(details);
      if (active) {
        const controls = element('div'), label = element('span', 'ACTIVE', 'badge');
        const domain = release.branch === 'main' ? release.project : previewName(release.branch, release.project);
        const link = element('a', 'Open live site ↗', 'button quiet'); link.href = `https://${domain}.permahub.click`; link.target = '_blank'; link.rel = 'noopener noreferrer'; controls.append(label, link); row.append(controls);
      } else {
        const rollback = element('button', 'Signed rollback', 'button quiet'); rollback.addEventListener('click', () => void busy(rollback, async () => { await mutate('deploy', '/api/v1/deploy', { project: release.project, branch: release.branch, rollback_id: release.id }); await refresh(); notice('Rollback signed and activated.'); })); row.append(rollback);
      }
      group.append(row);
    }
    list.append(group);
  }
}
function renderDomains(data: { domains: { fqdn: string; cloud_fqdn?: string; mode: string; expires_at: number | null; manifest_tx_id: string | null; repo?: string; branch?: string }[] }): void {
  if (!data.domains.length) { empty('domain-list', 'No active FlashNS records found. Link a manifest below or deploy a project.'); return; }
  const list = $('domain-list'); list.className = 'panel'; list.replaceChildren();
  for (const record of data.domains) {
    const row = element('div', '', 'row'), details = element('div');
    const fqdn = normalizeDomain(record.fqdn), cloud = normalizeDomain(record.cloud_fqdn ?? cloudAlias(fqdn));
    const live = element('a', `https://${cloud}`); live.href = `https://${cloud}`; live.target = '_blank'; live.rel = 'noopener noreferrer';
    details.append(element('strong', fqdn), live, element('small', record.manifest_tx_id ?? `${record.repo} · ${record.branch}`));
    const label = element('span', record.mode === 'permanent' ? 'PERMANENT' : '', 'badge'); if (record.expires_at) label.dataset.expires = String(record.expires_at);
    row.append(details, label); list.append(row);
  }
  countdowns();
}
function countdowns(): void { document.querySelectorAll<HTMLElement>('[data-expires]').forEach(node => { const seconds = Math.max(0, Number(node.dataset.expires) - Math.floor(Date.now() / 1000)); node.textContent = seconds ? `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m ${seconds % 60}s remaining` : 'EXPIRED'; }); }
setInterval(countdowns, 1000);
$('domain-form').addEventListener('submit', e => { e.preventDefault(); void busy((e as SubmitEvent).submitter as HTMLButtonElement, async () => {
  const data = new FormData(e.target as HTMLFormElement); await mutate('flashns', '/api/v1/flashns', { fqdn: normalizeDomain(String(data.get('subdomain'))), manifest_tx_id: String(data.get('manifest')), mode: String(data.get('mode')), ttl: Number(data.get('ttl')) }); await refresh(); notice('Domain link signed and saved.');
}); });
$('identity-open').addEventListener('click', () => $<HTMLDialogElement>('identity-dialog').showModal());
$('key-file').addEventListener('change', e => void busy(null, async () => {
  const input = e.target as HTMLInputElement, file = input.files?.[0]; if (!file) return;
  try {
    if (file.size > 4096) throw new Error('Key file is too large');
    const candidate = JSON.parse(await file.text()) as KeyFile;
    if (candidate.version !== 1 || candidate.algorithm !== 'ed25519' || !HEX256_RE.test(candidate.private_key) || !HEX256_RE.test(candidate.public_key)) throw new Error('Invalid Ed25519 key file');
    const jwk = await crypto.subtle.exportKey('jwk', await privateKey(candidate.private_key));
    if (!jwk.x || hex(fromBase64(jwk.x)) !== candidate.public_key) throw new Error('Key pair does not match');
    key = candidate; $('key-status').textContent = `Loaded ed25519:${key.public_key}`; $('identity-open').textContent = 'Signing key loaded';
    if (!$<HTMLInputElement>('owner').value) $<HTMLInputElement>('owner').value = `ed25519:${key.public_key}`;
    $<HTMLDialogElement>('identity-dialog').close(); notice('Signing key loaded in memory. Explore your owner identity to manage records.');
  } catch (e) { $('key-status').textContent = e instanceof Error ? e.message : String(e); throw e; } finally { input.value = ''; }
}));
$('forget-key').addEventListener('click', () => { key = null; $('key-status').textContent = 'Signing key cleared.'; $('identity-open').textContent = 'Load signing key'; });

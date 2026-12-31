import { createId, mutateDb, readDb } from '../store.mjs';
import {
  getCachedReleasesSnapshot,
  getRepoRelease,
  resolveSoftwareList,
} from '../github.mjs';

export function registerSoftwareRoutes(app) {
  app.get('/api/software', async (req, res) => {
    const db = readDb();
    const force = req.query.refresh === '1';
    if (force) {
      const software = await resolveSoftwareList(db.software, { force: true });
      return res.json({ software });
    }
    const software = getCachedReleasesSnapshot(db.software);
    res.json({ software });
  });

  app.post('/api/software/refresh', async (req, res) => {
    const db = readDb();
    const targetId = req.body?.id;
    if (targetId) {
      const item = db.software.find((s) => s.id === targetId);
      if (!item) return res.status(404).json({ error: '软件不存在' });
      const release = item.type === 'github' ? await getRepoRelease(item.repo, { force: true }) : null;
      return res.json({ item: { ...item, release } });
    }
    const software = await resolveSoftwareList(db.software, { force: true });
    res.json({ software });
  });

  app.post('/api/software', async (req, res) => {
    const body = req.body || {};
    const rawRepo = String(body.repo || '').trim();
    const rawDirect = String(body.directUrl || '').trim();
    const isGithub = Boolean(rawRepo) && !rawDirect;

    let repo = '';
    if (isGithub) {
      repo = rawRepo
        .replace(/^https?:\/\/github\.com\//i, '')
        .replace(/\/releases.*$/i, '')
        .replace(/\/+$/, '')
        .replace(/\.git$/i, '');
      if (!/^[\w-]+\/[\w.-]+$/.test(repo) || /\/\.{1,2}$/.test(repo)) {
        return res
          .status(400)
          .json({ error: '请输入正确的 GitHub 仓库（例如 owner/repo 或 GitHub 链接）' });
      }
    } else if (!/^https?:\/\//i.test(rawDirect)) {
      return res.status(400).json({ error: '请输入 GitHub 仓库或合法的直链下载地址' });
    }

    const name =
      String(body.name || '').trim() || (isGithub ? repo.split('/')[1] : '自定义软件');

    const item = {
      id: createId('sw'),
      name,
      type: isGithub ? 'github' : 'direct',
      ...(isGithub ? { repo } : { directUrl: rawDirect }),
      wingetId: String(body.wingetId || '').trim() || undefined,
      tag: String(body.tag || '').trim() || '实用工具',
      desc:
        String(body.desc || '').trim() ||
        (isGithub ? `来自 GitHub · ${repo}` : '自定义下载链接'),
      builtin: false,
    };

    mutateDb((db) => {
      db.software.push(item);
    }, ['software']);

    const release = isGithub ? await getRepoRelease(repo, { force: true }) : null;
    res.status(201).json({ item: { ...item, release } });
  });

  app.delete('/api/software/:id', (req, res) => {
    const { id } = req.params;
    let removed = false;
    mutateDb((db) => {
      const target = db.software.find((s) => s.id === id);
      if (!target) return false;
      db.software = db.software.filter((s) => s.id !== id);
      removed = true;
      if (target.builtin) {
        db.dismissedBuiltinSoftwareIds = Array.isArray(db.dismissedBuiltinSoftwareIds)
          ? db.dismissedBuiltinSoftwareIds
          : [];
        if (!db.dismissedBuiltinSoftwareIds.includes(id)) {
          db.dismissedBuiltinSoftwareIds.push(id);
        }
      }
    }, ['software','dismissedBuiltinSoftwareIds']);
    if (!removed) return res.status(404).json({ error: '软件不存在' });
    res.json({ ok: true });
  });
}

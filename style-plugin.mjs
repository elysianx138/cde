import fs from 'node:fs';
import path from 'node:path';

export function readProfiles(WORKSPACE_ROOT, safeJoin) {
  const profiles = [];
  const localGuide = safeJoin(WORKSPACE_ROOT, '文章接手文档.md');
  if (localGuide && fs.existsSync(localGuide) && fs.statSync(localGuide).isFile()) {
    profiles.push({
      id: 'editorial-guide',
      name: '默认专栏规范（文章接手文档.md）',
      path: '文章接手文档.md',
      preview: fs.readFileSync(localGuide, 'utf8').slice(0, 600),
    });
  }
  const profilesDir = safeJoin(WORKSPACE_ROOT, 'profiles');
  if (fs.existsSync(profilesDir)) {
    for (const file of fs.readdirSync(profilesDir).filter((f) => f.endsWith('.md'))) {
      const full = safeJoin(profilesDir, file);
      if (!full || !fs.statSync(full).isFile()) continue;
      profiles.push({
        id: path.basename(file, '.md'),
        name: file,
        path: `profiles/${file}`,
        preview: fs.readFileSync(full, 'utf8').slice(0, 600),
      });
    }
  }
  return profiles;
}

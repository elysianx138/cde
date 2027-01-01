export function activate({on, own, root, state, esc, fmtNum, formatPublishedTooltip, saveCollapsedFolders,
  moveArticleToFolder, createArticle, openFolderModal, deleteEmptyFolder, openArticle, isDesktopMode}) {
  const $ = id => root.querySelector('#' + id);
  function renderArticleRowHtml(a, depth, { showFolder = false } = {}) {
    const active = !state.activePageTab && a.slug === state.activeSlug ? 'active' : '';
    const dotCls = a.status === 'archived' || a.status === 'published' ? 'archived' : a.status === 'ready' ? 'ready' : '';
    const folderTag = showFolder && a.folder
      ? `<span class="row-folder-tag" title="${esc(a.folder)}">${esc(a.folder.split('/').pop())}</span>`
      : '';
    const pubCount = a.publishedCount || Object.keys(a.published || {}).length;
    const pubBadge = pubCount > 0
      ? `<span class="row-pub-badge" title="已分发：${esc(formatPublishedTooltip(a.published))}">已发 ${pubCount}</span>`
      : '';
    const tipParts = [`${fmtNum(a.wordCount || 0)} 字`, a.updatedAt ? a.updatedAt.slice(0, 10) : ''];
    if (pubCount > 0) tipParts.push(`已发：${formatPublishedTooltip(a.published)}`);
    return `
      <button class="tree-file ${active}" style="--depth:${depth}" data-slug="${esc(a.slug)}" draggable="true" type="button" title="${esc(tipParts.filter(Boolean).join(' · '))}">
        <i class="st-dot ${dotCls}"></i>
        <span class="row-title">${esc(a.title)}</span>
        ${folderTag}
        ${pubBadge}
      </button>`;
  }

  function buildVaultTree(folders, articles) {
    const root = { path: '', name: '', children: new Map(), articles: [] };
    const ensureNode = (folderPath) => {
      if (!folderPath) return root;
      const segs = folderPath.split('/');
      let cur = root;
      let acc = '';
      for (const seg of segs) {
        acc = acc ? `${acc}/${seg}` : seg;
        if (!cur.children.has(seg)) {
          cur.children.set(seg, { path: acc, name: seg, children: new Map(), articles: [] });
        }
        cur = cur.children.get(seg);
      }
      return cur;
    };
    for (const f of folders || []) ensureNode(f.path);
    for (const a of articles || []) {
      ensureNode(a.folder || '').articles.push(a);
    }
    const countTotal = (node) => {
      let n = node.articles.length;
      for (const child of node.children.values()) n += countTotal(child);
      node.totalCount = n;
      return n;
    };
    countTotal(root);
    return root;
  }

  const CHEV_SVG = '<svg class="tree-chev" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>';
  const FOLDER_SVG = '<svg class="tree-ficon" viewBox="0 0 24 24"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9L9.6 3.9A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>';
  const ACT_ADD_SVG = '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>';
  const ACT_EDIT_SVG = '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
  const ACT_DEL_SVG = '<svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>';

  function renderSheetList() {
    const q = ($('articleSearch').value || '').trim().toLowerCase();

    let draftCount = 0;
    let readyCount = 0;
    let archivedCount = 0;
    for (const a of state.articles) {
      if (a.status === 'ready') readyCount += 1;
      else if (a.status === 'archived') archivedCount += 1;
      else draftCount += 1;
    }
    if ($('svCountActive')) $('svCountActive').textContent = String(draftCount + readyCount);
    if ($('svCountDraft')) $('svCountDraft').textContent = String(draftCount);
    if ($('svCountReady')) $('svCountReady').textContent = String(readyCount);
    if ($('svCountArchived')) $('svCountArchived').textContent = String(archivedCount);

    const filtered = state.articles.filter((a) => {
      if (q) {
        return a.title.toLowerCase().includes(q)
          || a.slug.toLowerCase().includes(q)
          || (a.folder || '').toLowerCase().includes(q);
      }
      if (state.filter === 'active') return a.status !== 'archived';
      if (state.filter === 'draft') return a.status === 'draft';
      if (state.filter === 'ready') return a.status === 'ready';
      if (state.filter === 'archived') return a.status === 'archived';
      return true;
    });

    const listEl = $('sheetList');
    const flatMode = Boolean(q) || state.filter !== 'active';

    if (flatMode) {
      listEl.innerHTML = filtered.map((a) => renderArticleRowHtml(a, 0, { showFolder: true })).join('')
        || '<div class="empty-line">无匹配稿件</div>';
    } else {
      const tree = buildVaultTree(state.folders, filtered);
      const out = [];
      const renderNode = (node, depth) => {
        const sortedFolders = Array.from(node.children.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
        for (const child of sortedFolders) {
          const isOpen = !state.collapsedFolders.has(child.path);
          const canDelete = child.totalCount === 0 && child.children.size === 0;
          out.push(`
            <div class="tree-folder ${isOpen ? 'open' : ''}" style="--depth:${depth}" data-folder="${esc(child.path)}" role="button" tabindex="0">
              ${CHEV_SVG}
              ${FOLDER_SVG}
              <span class="tree-fname" title="${esc(child.path)}">${esc(child.name)}</span>
              <span class="tree-count">${child.totalCount}</span>
              <span class="tree-actions">
                <button class="tree-act" data-folder-new="${esc(child.path)}" type="button" title="在此新建稿件">${ACT_ADD_SVG}</button>
                <button class="tree-act" data-folder-rename="${esc(child.path)}" type="button" title="重命名文件夹">${ACT_EDIT_SVG}</button>
                ${canDelete ? `<button class="tree-act" data-folder-del="${esc(child.path)}" type="button" title="删除空文件夹">${ACT_DEL_SVG}</button>` : ''}
              </span>
            </div>`);
          if (isOpen) {
            if (child.children.size === 0 && child.articles.length === 0) {
              out.push(`<div class="tree-empty-folder" style="--depth:${depth}">空文件夹 · 可拖入稿件</div>`);
            } else {
              renderNode(child, depth + 1);
            }
          }
        }
        for (const a of node.articles) {
          out.push(renderArticleRowHtml(a, depth, { showFolder: false }));
        }
      };
      renderNode(tree, 0);
      listEl.innerHTML = out.join('') || '<div class="empty-line">暂无稿件，点击右上角新建</div>';
    }

    // Bind folder toggle & actions
    listEl.querySelectorAll('.tree-folder').forEach((row) => {
      const folderPath = row.dataset.folder;
      const toggle = () => {
        if (state.collapsedFolders.has(folderPath)) state.collapsedFolders.delete(folderPath);
        else state.collapsedFolders.add(folderPath);
        saveCollapsedFolders();
        renderSheetList();
      };
      row.addEventListener('click', (e) => {
        if (e.target.closest('.tree-act')) return;
        toggle();
      });
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
      });
      row.addEventListener('dragover', (e) => {
        if (!state.draggingSlug) return;
        e.preventDefault();
        e.stopPropagation();
        row.classList.add('drag-over');
      });
      row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
      row.addEventListener('drop', (e) => {
        if (!state.draggingSlug) return;
        e.preventDefault();
        e.stopPropagation();
        row.classList.remove('drag-over');
        const slug = state.draggingSlug;
        state.draggingSlug = null;
        moveArticleToFolder(slug, folderPath);
      });
    });

    listEl.querySelectorAll('[data-folder-new]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        createArticle(btn.dataset.folderNew);
      });
    });
    listEl.querySelectorAll('[data-folder-rename]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openFolderModal({ mode: 'rename', targetPath: btn.dataset.folderRename });
      });
    });
    listEl.querySelectorAll('[data-folder-del]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteEmptyFolder(btn.dataset.folderDel);
      });
    });

    // Bind article click & drag
    listEl.querySelectorAll('[data-slug]').forEach((btn) => {
      btn.addEventListener('click', () => openArticle(btn.dataset.slug));
      btn.addEventListener('dragstart', (e) => {
        state.draggingSlug = btn.dataset.slug;
        btn.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', btn.dataset.slug);
        }
      });
      btn.addEventListener('dragend', () => {
        state.draggingSlug = null;
        btn.classList.remove('dragging');
        listEl.classList.remove('drag-root-over');
        listEl.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'));
      });
    });

    if ($('vaultNameText')) {
      $('vaultNameText').textContent = state.vaultName || 'articles';
      $('vaultName').title = state.vaultRoot || state.vaultName || 'articles';
    }
    if ($('btnChooseVault')) {
      $('btnChooseVault').hidden = !isDesktopMode();
    }
  }

  own(() => { $('sheetList').replaceChildren(); state.draggingSlug = null; });
  on('files.refresh',renderSheetList);
  renderSheetList();
}

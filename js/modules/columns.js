Object.assign(NYM.prototype, {

    // A channel's identity is `geohash || channel`; repair saved descs carrying a stale half of that pair.
    _cvNormaliseDesc(desc) {
        if (!desc || desc.type !== 'channel') return desc;
        const id = desc.geohash || desc.channel;
        if (!id) return desc;
        const reg = this.channels && this.channels.get(id);
        if (reg && (reg.channel !== desc.channel || (reg.geohash || '') !== (desc.geohash || ''))) {
            return { ...desc, channel: reg.channel, geohash: reg.geohash || '' };
        }
        if (reg) return desc;
        // The shipped sidebar row or a stored `#id` history proves an unregistered channel is geohash-keyed.
        if (!desc.geohash) {
            const item = typeof document !== 'undefined'
                ? document.querySelector(`.channel-item[data-geohash="${id}"]`) : null;
            if (item || (this.messages && this.messages.has(`#${id}`))) {
                return { ...desc, channel: id, geohash: id };
            }
        }
        return desc;
    },

    _cvColKey(desc) {
        if (!desc) return null;
        if (desc.type === 'channel') return desc.geohash ? `#${desc.geohash}` : desc.channel;
        if (desc.type === 'pm') return this.getPMConversationKey(desc.pubkey);
        if (desc.type === 'group') return this.getGroupConversationKey(desc.groupId);
        return null;
    },

    _cvListForKey(key) {
        if (!key || !this._cvKeyToList) return null;
        return this._cvKeyToList.get(key) || null;
    },

    _cvColumnForKey(key) {
        if (!key || !this._cvColumns) return null;
        return this._cvColumns.find(c => c.key === key) || null;
    },

    // Only the focused, pinned-to-bottom column clears its unread badge.
    _cvMarkColumnRead(key) {
        const col = this._cvColumnForKey(key);
        if (!this._cvActive || !col || !col.listEl) return false;
        if (this._cvFocusedId !== col.id) return false;
        if (document.hidden || col._atBottom === false) return false;
        if (this.unreadCounts && (this.unreadCounts.get(key) || 0) > 0) {
            if (typeof this.clearUnreadCount === 'function') this.clearUnreadCount(key);
        } else if (typeof this._markChannelRead === 'function') {
            this._markChannelRead(key);
        }
        return true;
    },

    _cvMarkVisibleColumnsRead() {
        if (!this._cvActive) return;
        for (const col of this._cvColumns) this._cvMarkColumnRead(col.key);
    },

    applyChatViewMode(mode) {
        if (mode === 'columns') this._cvEnable();
        else this._cvDisable();
    },

    _renderColumnSkeletons() {
        const strip = document.getElementById('columnsStrip');
        if (!strip || this._cvActive) return;
        if (typeof this._buildMessageSkeleton !== 'function') return;
        strip.querySelectorAll('.cv-skeleton-col .cv-list').forEach(list => {
            if (!list.querySelector('.msg-skeleton')) list.appendChild(this._buildMessageSkeleton());
        });
    },

    _cvEnable() {
        if (this._cvActive) { this._cvSeedIfNeeded(); return; }
        this._cvColumns = this._cvColumns || [];
        this._cvKeyToList = this._cvKeyToList || new Map();
        this._cvBuildStrip();
        if (this._cvStrip) this._cvStrip.querySelectorAll('.cv-skeleton-col').forEach(el => el.remove());
        document.body.classList.add('columns-mode');
        this._cvActive = true;
        const carry = this.activeThread && this.activeThread.ctx && this.threadsEnabled() ? this.activeThread : null;
        if (typeof this._closeThreadViewOnSwitch === 'function') this._closeThreadViewOnSwitch();
        // Clear the hidden single-view container so its stale nodes don't trip the global dedupe.
        const mc = document.getElementById('messagesContainer');
        if (mc) { mc.innerHTML = ''; mc.dataset.lastChannel = ''; }
        // Seeding errors must not cost the columns their first paint and focus.
        try {
            this._cvSeedIfNeeded();
        } catch (e) {
            console.warn('[NYM] Column seeding failed:', e && e.message);
        }
        if (!this._cvColumns.length) this._cvSeedDefaults();
        this._cvRenderAll();
        const firstChannel = this._cvColumns.find(c => c.type === 'channel');
        this._cvPrimaryId = firstChannel ? firstChannel.id : null;
        const first = this._cvColumns[0];
        if (first) this._cvFocusColumn(first.id);
        if (carry) this._cvCarryThread(carry);
        this._cvRebuildHeaderDots();
        // The store is still filling here, so two settle passes catch late arrivals.
        this._cvScheduleReconcile(600);
        setTimeout(() => this._cvScheduleReconcile(0), 2500);
    },

    _cvDisable() {
        // Always clear the layout class; theme-init may have applied it at boot.
        document.body.classList.remove('columns-mode');
        const strip0 = document.getElementById('columnsStrip');
        if (strip0) strip0.querySelectorAll('.cv-skeleton-col').forEach(el => el.remove());
        this._cvCancelPendingRender();
        if (!this._cvActive) return;
        const focused = this._cvColumns.find(c => c.id === this._cvFocusedId) || this._cvColumns[0];
        const at = this.activeThread;
        const carry = at && at.ctx && focused && focused.listEl === this._threadContainer && at.ctx.storageKey === focused.key ? at : null;
        if (typeof this._threadDropColumns === 'function') this._threadDropColumns();
        this._cvActive = false;
        // Keep the saved layout so a re-enable rebuilds from storage rather than stale objects.
        for (const c of (this._cvColumns || [])) { if (c._observer) c._observer.disconnect(); }
        if (this._cvTabsOverlay) { this._cvTabsOverlay.remove(); this._cvTabsOverlay = null; }
        if (this._cvPager) { this._cvPager.remove(); this._cvPager = null; }
        if (this._cvStrip) { this._cvStrip.remove(); this._cvStrip = null; }
        this._cvKeyToList && this._cvKeyToList.clear();
        this._cvColumns = [];
        this._cvSeeded = false;
        this._cvPrimaryId = null;
        this._cvFocusedId = null;
        // Reset so the reopened conversation fully renders instead of being skipped as current.
        this.inPMMode = false;
        this.currentChannel = null; this.currentGeohash = null;
        this.currentPM = null; this.currentGroup = null;
        const mc = document.getElementById('messagesContainer');
        if (mc) mc.dataset.lastChannel = '';
        if (focused) this._cvOpenInSingleView(focused);
        else this.switchChannel('nymchat', 'nymchat');
        if (carry && typeof this.openThreadView === 'function') this.openThreadView(carry.rootId, carry.ctx, { push: false });
    },

    _cvCarryThread(at) {
        const col = this._cvColumnForKey(at.ctx.storageKey);
        if (!col || typeof this.openThreadView !== 'function') return;
        const focused = this._cvFocusedId;
        this.openThreadView(at.rootId, at.ctx, { push: false });
        if (focused && focused !== col.id) this._cvFocusColumn(focused);
    },

    _cvOpenInSingleView(desc) {
        if (desc.type === 'channel') this.switchChannel(desc.channel, desc.geohash || '');
        else if (desc.type === 'pm') this.openPM(desc.nym, desc.pubkey);
        else if (desc.type === 'group') this.openGroup(desc.groupId);
    },

    _cvBuildStrip() {
        const anchor = document.getElementById('messagesScroller');
        if (!anchor || this._cvStrip) return;

        // Reuse the skeleton strip shipped in the HTML; recreate it after a disable/enable cycle.
        let strip = document.getElementById('columnsStrip');
        if (!strip) {
            strip = document.createElement('div');
            strip.id = 'columnsStrip';
            strip.className = 'cv-strip';
            anchor.parentNode.insertBefore(strip, anchor.nextSibling);
        }
        if (!strip.querySelector('.cv-add-column')) {
            const addBtn = document.createElement('button');
            addBtn.className = 'cv-add-column';
            addBtn.type = 'button';
            addBtn.textContent = '+ Add column';
            strip.appendChild(addBtn);
        }
        this._cvStrip = strip;

        if (!this._cvPager) {
            const pager = document.createElement('div');
            pager.className = 'cv-pager';
            pager.title = 'Switch columns';
            pager.addEventListener('click', () => this._cvOpenTabsView());
            strip.parentNode.insertBefore(pager, strip);
            this._cvPager = pager;
        }

        this.setupSwipeToReply(strip);
        this.setupDoubleClickToReply(strip);

        strip.addEventListener('scroll', () => {
            if (this._cvStrip === strip) this._cvRecheckShown();
        }, { passive: true });
        if (typeof ResizeObserver === 'function') {
            let width = strip.clientWidth;
            const sized = new ResizeObserver(() => {
                if (this._cvStrip !== strip) { sized.disconnect(); return; }
                if (strip.clientWidth !== width) {
                    width = strip.clientWidth;
                    if (!strip.querySelector('.cv-picker')) this._cvShowFocusedPage();
                }
                this._cvRecheckShown();
            });
            sized.observe(strip);
        }

        const focusFrom = (target) => {
            this._cvRevealId = null;
            if (!target || !target.closest || target.closest('.cv-col-move, .cv-col-close, .cv-col-dots, .cv-add-column, .cv-picker')) return;
            const colEl = target.closest('.cv-column');
            if (!colEl || !colEl.dataset.colId || colEl.dataset.colId === this._cvFocusedId) return;
            const col = this._cvColumns.find(c => c.id === colEl.dataset.colId);
            if (!col) return;
            this._cvOpenConversation(this._cvDescForSave(col), { reveal: false });
            this._cvRevealId = col.id;
        };
        strip.addEventListener('pointerdown', (e) => focusFrom(e.target), true);
        strip.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') focusFrom(e.target);
        }, true);

        strip.addEventListener('click', (e) => {
            const move = e.target.closest('.cv-col-move');
            if (move) {
                e.stopPropagation();
                const dir = move.dataset.dir === 'right' ? 1 : -1;
                if (window.innerWidth <= 768) this._cvStepFocused(dir);
                else this._cvMoveColumn(move.dataset.colId, dir);
                return;
            }
            const close = e.target.closest('.cv-col-close');
            if (close && !close.classList.contains('cv-picker-close')) {
                e.stopPropagation(); this.cvRequestRemoveColumn(close.dataset.colId); return;
            }
            if (e.target.closest('.cv-col-dots')) { e.stopPropagation(); this._cvOpenTabsView(); return; }
            if (e.target.closest('.cv-add-column')) { this._cvOpenAddColumn(); return; }
            if (e.target.closest('.cv-picker')) return;
            const colEl = e.target.closest('.cv-column');
            const reveal = this._cvRevealId;
            this._cvRevealId = null;
            if (colEl && colEl.dataset.colId && colEl.dataset.colId !== this._cvFocusedId) {
                const col = this._cvColumns.find(c => c.id === colEl.dataset.colId);
                if (col) this._cvOpenConversation(this._cvDescForSave(col));
            } else if (colEl && reveal && colEl.dataset.colId === reveal) {
                const col = this._cvColumns.find(c => c.id === reveal);
                if (col) this._cvScrollToCol(col);
            }
        });
    },

    _cvSeedIfNeeded() {
        if (this._cvSeeded) return;
        const saved = this._cvLoadLayout();
        if (saved && saved.length) {
            this._cvColumns = [];
            for (const d of saved) if (!this._cvDescGone(d)) this.cvAddColumn(d, { render: false, save: false, focus: false });
            this._cvSeeded = true;
            // Deliberately not saving here: this runs during boot before synced settings may have loaded.
        }
    },

    _cvSeedDefaults(opts) {
        const pmOnly = this.settings && this.settings.groupChatPMOnlyMode;
        const descs = pmOnly ? [] : [{ type: 'channel', channel: 'nymchat', geohash: 'nymchat' }];
        const pm = this._cvMostRecent(this.pmConversations);
        if (pm) descs.push({ type: 'pm', pubkey: pm.key, nym: pm.val.nym });
        const grp = this._cvMostRecent(this.groupConversations);
        if (grp) descs.push({ type: 'group', groupId: grp.key });
        for (const d of descs) this.cvAddColumn(d, { render: false, save: false, focus: false });
        this._cvSeeded = true;
        if (!opts || opts.save !== false) this._cvSaveLayout();
    },

    _cvDescHidden(desc, includeHidden) {
        if (!desc) return false;
        const F = window.NymContentFilter;
        if (desc.type === 'pm') {
            if (!desc.pubkey) return false;
            if (!includeHidden) return !!(this.blockedUsers && this.blockedUsers.has(desc.pubkey));
            return typeof this.isPersonHidden === 'function' && this.isPersonHidden(desc.pubkey, desc.nym);
        }
        if (desc.type === 'channel' && F && typeof this._cfCtx === 'function') {
            const key = desc.geohash || desc.channel || '';
            return includeHidden ? F.channelHidden(this._cfCtx(), key) : F.channelBlocked(this._cfCtx(), key);
        }
        return false;
    },

    _cvRefreshForFilters() {
        if (!Array.isArray(this._cvColumns) || !this._cvColumns.length || typeof this.cvRemoveColumn !== 'function') return;
        for (const col of this._cvColumns.slice()) {
            if (this._cvDescHidden(col, false)) this.cvRemoveColumn(col.id);
        }
    },

    _cvDescGone(desc) {
        if (!desc) return false;
        if (desc.type === 'pm') {
            return !!(this.closedPMs && this.closedPMs.has(desc.pubkey)) && !(this.pmConversations && this.pmConversations.has(desc.pubkey));
        }
        if (desc.type === 'group') {
            return !!(this.leftGroups && this.leftGroups.has(desc.groupId)) && !(this.groupConversations && this.groupConversations.has(desc.groupId));
        }
        return false;
    },

    _cvDropGone() {
        if (!this._cvActive || !Array.isArray(this._cvColumns)) return;
        for (const col of this._cvColumns.slice()) {
            if (this._cvDescGone(col)) this.cvRemoveColumn(col.id);
        }
        if (!this._cvColumns.length && this._cvSeeded) this.switchChannel('nymchat', 'nymchat');
    },

    _cvTakeColumn(key) {
        if (!this._cvActive || !Array.isArray(this._cvColumns)) return null;
        const at = this._cvColumns.findIndex(c => c.key === key);
        if (at < 0) return null;
        const col = this._cvColumns[at];
        const taken = {
            desc: this._cvDescForSave(col), at,
            primary: this._cvPrimaryId === col.id, focused: this._cvFocusedId === col.id
        };
        this.cvRemoveColumn(col.id);
        return taken;
    },

    _cvPutColumn(taken) {
        const keep = this._cvFocusedId;
        this._cvRestoreColumn(taken.desc, taken.at, taken.primary);
        if (!taken.focused && this._cvColumns.some(c => c.id === keep)) this._cvFocusColumn(keep);
    },

    _cvMostRecent(map) {
        if (!map || !map.size) return null;
        let best = null, max = -1;
        for (const [key, val] of map) {
            if (map === this.pmConversations && this._cvDescHidden({ type: 'pm', pubkey: key, nym: val && val.nym }, false)) continue;
            const t = (val && val.lastMessageTime) || 0;
            if (t > max) { max = t; best = { key, val }; }
        }
        return best;
    },

    cvAddColumn(desc, opts = {}) {
        const { render = true, save = true, focus = true } = opts;
        if (this.settings && this.settings.groupChatPMOnlyMode && desc && desc.type === 'channel') return;
        desc = this._cvNormaliseDesc(desc);
        if (this._cvDescHidden(desc, false)) return;
        const key = this._cvColKey(desc);
        if (!key) return;
        const existing = this._cvColumns.find(c => c.key === key);
        if (existing) { if (focus) this._cvFocusColumn(existing.id); return; }
        const col = { id: 'cvc_' + Math.random().toString(36).slice(2, 9), key, ...desc };
        this._cvColumns.push(col);
        if (desc.type === 'channel') this._cvSubscribeChannel(desc.channel, desc.geohash);
        this._cvBuildColumnEl(col);
        this._cvKeyToList.set(key, col.listEl);
        if (render) { this._cvRenderColumn(col); this._cvRebuildHeaderDots(); }
        if (save) this._cvSaveLayout();
        if (focus) this._cvFocusColumn(col.id);
    },

    cvRequestRemoveColumn(id) {
        const idx = this._cvColumns.findIndex(c => c.id === id);
        if (idx < 0) return;
        const col = this._cvColumns[idx];
        const title = this._cvColTitle(col);
        const desc = this._cvDescForSave(col);
        const wasPrimary = this._cvPrimaryId === id;
        this.cvRemoveColumn(id);
        if (typeof this.showUndoToast !== 'function') return;
        const text = typeof this.uiText === 'function'
            ? this.uiText('Closed the "{title}" column').replace('{title}', title)
            : 'Closed the "' + title + '" column';
        this.showUndoToast(text, () => this._cvRestoreColumn(desc, idx, wasPrimary));
    },

    _cvRestoreColumn(desc, idx, wasPrimary) {
        if (!this._cvActive) return;
        const key = this._cvColKey(desc);
        if (!key || this._cvColumns.some(c => c.key === key)) return;
        this.cvAddColumn(desc, { focus: false });
        const col = this._cvColumns.find(c => c.key === key);
        if (!col) return;
        const from = this._cvColumns.indexOf(col);
        const to = Math.min(idx, this._cvColumns.length - 1);
        if (from !== to) {
            this._cvColumns.splice(from, 1);
            this._cvColumns.splice(to, 0, col);
            const addBtn = this._cvStrip.querySelector('.cv-add-column');
            for (const c of this._cvColumns) this._cvStrip.insertBefore(c.el, addBtn || null);
            this._cvSaveLayout();
            this._cvRebuildHeaderDots();
        }
        if (wasPrimary && !this._cvPrimaryId) this._cvPrimaryId = col.id;
        this._cvFocusColumn(col.id);
        this._cvScrollToCol(col);
    },

    cvRemoveColumn(id) {
        const idx = this._cvColumns.findIndex(c => c.id === id);
        if (idx < 0) return;
        const col = this._cvColumns[idx];
        if (typeof this._threadDropIn === 'function') this._threadDropIn(col.listEl);
        this._cvKeyToList.delete(col.key);
        if (col._observer) col._observer.disconnect();
        if (col.el) col.el.remove();
        this._cvColumns.splice(idx, 1);
        if (this._cvPrimaryId === id) this._cvPrimaryId = null;
        if (this._cvFocusedId === id) {
            const next = this._cvColumns[Math.min(idx, this._cvColumns.length - 1)];
            if (next) this._cvFocusColumn(next.id);
        }
        this._cvSaveLayout();
        this._cvRebuildHeaderDots();
        this._cvRecheckShown();
    },

    _cvRecheckShown() {
        if (this._cvRecheckPending || typeof requestAnimationFrame !== 'function') return;
        this._cvRecheckPending = true;
        requestAnimationFrame(() => {
            this._cvRecheckPending = false;
            if (!this._cvStrip || typeof this._cnUpdateFabs !== 'function') return;
            for (const c of this._cvColumns || []) {
                if (c && c.key && this._notifColumnOnScreen(c)) this._cnUpdateFabs(c.key);
            }
        });
    },

    // Mirrors single-view nav history so back/forward drive column navigation too.
    _cvOpenConversation(desc, opts = {}) {
        desc = this._cvNormaliseDesc(desc);
        if (this._cvDescHidden(desc, false)) return;
        const key = this._cvColKey(desc);
        if (!key) return;
        if (window.innerWidth <= 1024 && typeof this.closeSidebar === 'function') this.closeSidebar();
        const existing = this._cvColumns.find(c => c.key === key);
        if (existing) {
            this._cvFocusColumn(existing.id);
            if (opts.reveal !== false) this._cvScrollToCol(existing);
        } else if (!opts.forceNew && desc.type === 'channel' &&
            this._cvColumns.some(c => c.id === this._cvPrimaryId && c.type === 'channel')) {
            const primary = this._cvColumns.find(c => c.id === this._cvPrimaryId);
            this._cvNavigateColumn(primary, desc);
            this._cvFocusColumn(primary.id);
            this._cvScrollToCol(primary);
        } else {
            this.cvAddColumn(desc, { focus: true });
            const created = this._cvColumns.find(c => c.key === key);
            if (created) this._cvScrollToCol(created);
        }
        this._cvPushNav(desc);
    },

    _cvPushNav(desc) {
        if (this._navigating || typeof this._pushNavigation !== 'function') return;
        const col = this._cvColumns.find(c => c.key === this._cvColKey(desc));
        const open = col && typeof this._threadOpenFor === 'function' ? this._threadOpenFor(col.key) : null;
        const thread = open && typeof this._threadNavEntry === 'function' ? this._threadNavEntry(open.at.rootId, open.at.ctx) : null;
        const current = this.navigationHistory[this.navigationIndex];
        if (thread && current && current.type === 'thread' && current.rootId === thread.rootId) return;
        this._pushNavigation(this._cvNavEntry(desc));
        if (thread) this._pushNavigation(thread);
    },

    _cvNavEntry(desc) {
        if (desc.type === 'pm') return { type: 'pm', nym: desc.nym, pubkey: desc.pubkey };
        if (desc.type === 'group') return { type: 'group', groupId: desc.groupId };
        return { type: 'channel', channel: desc.channel, geohash: desc.geohash || '' };
    },

    _cvScrollToCol(col) {
        const idx = this._cvColumns.indexOf(col);
        if (idx >= 0) this._cvScrollToIndex(idx);
    },

    _cvSwitchToColumn(id) {
        const col = this._cvColumns.find(c => c.id === id);
        if (!col) return;
        this._cvFocusColumn(id);
        this._cvScrollToCol(col);
        this._cvPushNav(this._cvDescForSave(col));
    },

    _cvStepFocused(dir) {
        const idx = this._cvColumns.findIndex(c => c.id === this._cvFocusedId);
        if (idx < 0) return;
        const to = idx + dir;
        if (to < 0 || to >= this._cvColumns.length) return;
        this._cvSwitchToColumn(this._cvColumns[to].id);
    },

    _cvNavigateColumn(col, desc) {
        desc = this._cvNormaliseDesc(desc);
        if (typeof this._threadDropIn === 'function') this._threadDropIn(col.listEl);
        this._cvKeyToList.delete(col.key);
        col.type = desc.type;
        col.channel = desc.channel; col.geohash = desc.geohash || '';
        col.pubkey = desc.pubkey || null; col.nym = desc.nym || null; col.groupId = desc.groupId || null;
        col.key = this._cvColKey(col);
        this._cvKeyToList.set(col.key, col.listEl);
        if (col.type === 'channel') this._cvSubscribeChannel(col.channel, col.geohash);
        const iconEl = col.headerEl.querySelector('.cv-col-icon');
        const titleEl = col.headerEl.querySelector('.cv-col-title');
        if (iconEl) iconEl.innerHTML = this._cvColIcon(col);
        if (titleEl) { titleEl.innerHTML = this._cvColTitleHtml(col); if (typeof this._tintNick === 'function') this._tintNick(titleEl, col.type === 'pm' ? col.pubkey : ''); }
        col.listEl.innerHTML = '';
        this._cvRenderColumn(col);
        this._cvSaveLayout();
    },

    _cvMoveColumn(id, dir) {
        const from = this._cvColumns.findIndex(c => c.id === id);
        if (from < 0) return;
        const to = from + dir;
        if (to < 0 || to >= this._cvColumns.length) return;
        const [moved] = this._cvColumns.splice(from, 1);
        this._cvColumns.splice(to, 0, moved);
        const addBtn = this._cvStrip.querySelector('.cv-add-column');
        for (const c of this._cvColumns) this._cvStrip.insertBefore(c.el, addBtn || null);
        this._cvSaveLayout();
        this._cvRebuildHeaderDots();
        this._cvScrollToCol(moved);
        this._cvRecheckShown();
    },

    cvResetColumns(opts) {
        const quiet = !!(opts && opts.fromSync === true);
        try { localStorage.removeItem('nym_columns_layout'); } catch (_) { }
        this.columnsLayout = [];
        this._cvSeeded = false;
        if (!quiet && typeof this._colNoteReset === 'function') this._colNoteReset(Date.now());
        if (!quiet && typeof this.notePrefChanged === 'function') this.notePrefChanged('columnsLayout');
        if (!this._cvActive) {
            if (!quiet && typeof this._saveSettingsOrHold === 'function') this._saveSettingsOrHold();
            return;
        }
        if (typeof this._threadDropColumns === 'function') this._threadDropColumns();
        for (const c of [...this._cvColumns]) { if (c._observer) c._observer.disconnect(); if (c.el) c.el.remove(); }
        this._cvColumns = [];
        this._cvKeyToList.clear();
        this._cvSeedDefaults({ save: !quiet });
        this._cvRenderAll();
        const firstChannel = this._cvColumns.find(c => c.type === 'channel');
        this._cvPrimaryId = firstChannel ? firstChannel.id : null;
        const first = this._cvColumns[0];
        if (first) this._cvFocusColumn(first.id);
        this._cvRebuildHeaderDots();
    },

    _cvNameTint(desc) {
        if (desc.type === 'channel') return 'cv-name-channel';
        return desc.type === 'pm' && typeof this._nickTint === 'function' ? this._nickTint(desc.pubkey) : '';
    },

    _cvBuildColumnEl(col) {
        const el = document.createElement('div');
        el.className = 'cv-column';
        el.dataset.colId = col.id;
        el.draggable = false;

        const header = document.createElement('div');
        header.className = 'cv-column-header';
        header.innerHTML =
            `<span class="cv-drag-handle" aria-label="Drag to reorder" data-tip=""><svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><circle cx="9" cy="6" r="1.4"/><circle cx="15" cy="6" r="1.4"/><circle cx="9" cy="12" r="1.4"/><circle cx="15" cy="12" r="1.4"/><circle cx="9" cy="18" r="1.4"/><circle cx="15" cy="18" r="1.4"/></svg></span>` +
            `<span class="cv-col-icon">${this._cvColIcon(col)}</span>` +
            `<span class="cv-col-title ${col.type === 'pm' && typeof this._nickTint === 'function' ? this._nickTint(col.pubkey) : ''}">${this._cvColTitleHtml(col)}</span>` +
            `<span class="cv-col-dots" title="Switch columns"></span>` +
            `<span class="cv-col-unread"></span>` +
            `<button class="cv-col-move cv-col-move-left" data-col-id="${col.id}" data-dir="left" title="Previous column" aria-label="Previous column"><svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none"><polyline points="15 18 9 12 15 6"/></svg></button>` +
            `<button class="cv-col-move cv-col-move-right" data-col-id="${col.id}" data-dir="right" title="Next column" aria-label="Next column"><svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none"><polyline points="9 18 15 12 9 6"/></svg></button>` +
            `<button class="cv-col-close" data-col-id="${col.id}" title="Remove column" aria-label="Remove column"><svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>`;

        const scroller = document.createElement('div');
        scroller.className = 'cv-column-scroller messages-container cv-scroller';
        const list = document.createElement('div');
        list.className = 'cv-column-list messages-list cv-list';
        scroller.appendChild(list);

        el.appendChild(header);
        el.appendChild(scroller);

        const typing = document.createElement('div');
        typing.className = 'typing-indicator cv-typing';
        typing.innerHTML = '<div class="typing-indicator-avatars"></div><div class="typing-indicator-dots"><span></span><span></span><span></span></div><div class="typing-indicator-text"></div>';
        el.appendChild(typing);

        const scrollBtn = document.createElement('button');
        scrollBtn.className = 'cv-scroll-bottom';
        scrollBtn.title = 'Scroll to bottom';
        scrollBtn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"></polyline></svg>';
        scrollBtn.addEventListener('click', (e) => { e.stopPropagation(); if (typeof this._cnUnpin === 'function') this._cnUnpin(col.key); if (typeof this._threadToLatest === 'function') this._threadToLatest(col.listEl); scroller.scrollTo({ top: 0, behavior: 'smooth' }); });
        const fabRow = document.createElement('div');
        fabRow.className = 'cn-fabs cn-fabs-col';
        fabRow.appendChild(scrollBtn);
        el.appendChild(fabRow);

        const addBtn = this._cvStrip.querySelector('.cv-add-column');
        this._cvStrip.insertBefore(el, addBtn || null);

        col.el = el;
        col.headerEl = header;
        col.scrollerEl = scroller;
        col.listEl = list;
        col.typingEl = typing;
        col.typingAvatarsEl = typing.querySelector('.typing-indicator-avatars');
        col.typingTextEl = typing.querySelector('.typing-indicator-text');
        col.scrollBtn = scrollBtn;
        col._cnFabs = fabRow;
        col._atBottom = true;

        this._cvAttachColumnScroll(col);
        this._cvAttachAutoScroll(col);
        this._cvAttachDnd(col);
        if (typeof this._scheduleFloatOffsets === 'function') this._scheduleFloatOffsets();
    },

    _cvAttachAutoScroll(col) {
        if (typeof MutationObserver === 'undefined') return;
        let pending = false;
        col._observer = new MutationObserver((mutations) => {
            if (this._cvOwnArrived(col, mutations)) {
                const h = this._rowHeld;
                if (h && h.sc === col.scrollerEl) this._rowHoldEnd(h, false);
                requestAnimationFrame(() => {
                    if (!col.scrollerEl) return;
                    col.scrollerEl.scrollTop = 0;
                    col._atBottom = true;
                });
                return;
            }
            if (this.settings && this.settings.autoscroll === false) return;
            if (!col._atBottom || pending || this._readerAwayOn(col.scrollerEl)) return;
            if (!mutations.some(m => m.addedNodes && m.addedNodes.length)) return;
            pending = true;
            requestAnimationFrame(() => {
                pending = false;
                if (col._atBottom && col.scrollerEl && !this._readerAwayOn(col.scrollerEl)) col.scrollerEl.scrollTop = 0;
            });
        });
        col._observer.observe(col.listEl, { childList: true });
    },

    _cvOwnArrived(col, mutations) {
        if (!col.listEl) return false;
        const sel = '.message.self[data-message-id]';
        if (!mutations.some((m) => [...(m.addedNodes || [])].some((n) => n.nodeType === 1 && (n.matches(sel) || !!n.querySelector(sel))))) return false;
        const rows = col.listEl.querySelectorAll('.message[data-message-id]');
        const newest = rows.length ? rows[rows.length - 1] : null;
        if (!newest || !newest.classList.contains('self')) return false;
        if (Date.now() - (parseInt(newest.dataset.timestamp, 10) || 0) >= 15000) return false;
        return mutations.some((m) => [...(m.addedNodes || [])].some((n) => n === newest || (n.nodeType === 1 && n.contains(newest))));
    },

    _cvScrollFocusedToBottom() {
        const col = this._cvColumns && this._cvColumns.find(c => c.id === this._cvFocusedId);
        if (!col || !col.scrollerEl || col._atBottom === false) return;
        requestAnimationFrame(() => { if (col.scrollerEl && !this._readerAwayOn(col.scrollerEl)) col.scrollerEl.scrollTop = 0; });
    },

    _cvColIcon(col) {
        if (col.type === 'pm' && col.pubkey) {
            const src = this.getAvatarUrl(col.pubkey);
            return `<img class="avatar-pm${this._ringPeek(col.pubkey)}" src="${this.escapeHtml(src)}" data-avatar-pubkey="${this._safePubkey(col.pubkey)}" alt="" width="20" height="20" decoding="async" loading="lazy">`;
        }
        if (col.type === 'group') {
            const g = this.groupConversations && this.groupConversations.get(col.groupId);
            const gsrc = g && g.avatar && !(typeof this._groupMetaHidden === 'function' && this._groupMetaHidden(g, 'avatar'))
                ? this._profileMediaUrl(g.avatar) : null;
            if (gsrc) {
                return `<img class="avatar-pm" src="${this.escapeHtml(gsrc)}" alt="" width="20" height="20" decoding="async" loading="lazy">`;
            }
            return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="7" r="2.75"/><path d="M5 21v-1.5a7 7 0 0 1 14 0V21"/><circle cx="4.5" cy="9.5" r="2"/><path d="M1 20v-1a4.5 4.5 0 0 1 5.5-4.35"/><circle cx="19.5" cy="9.5" r="2"/><path d="M23 20v-1a4.5 4.5 0 0 0-5.5-4.35"/></svg>`;
        }
        return this._channelGlyphSvg(!!this.channelGeohashKey(col.channel, col.geohash), 16);
    },

    _cvColTitle(col) {
        if (col.type === 'channel' && typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(col.geohash || col.channel)) return window.NymMeshChannel.LABEL;
        if (col.type === 'channel') return '#' + (col.geohash || col.channel);
        if (col.type === 'pm') {
            const conv = this.pmConversations && this.pmConversations.get(col.pubkey);
            const resolved = this.resolveDisplayNym(col.pubkey, (conv && conv.nym) || col.nym || '');
            if (resolved && resolved.toLowerCase() !== 'nym') return resolved;
            return (conv && conv.nym) || col.nym || (this.getDisplayNym && this.getDisplayNym(col.pubkey)) || this.uiText('Private message');
        }
        if (col.type === 'group') {
            const g = this.groupConversations && this.groupConversations.get(col.groupId);
            return g ? (typeof this._groupLabel === 'function' ? this._groupLabel(g) : (g.name || this.uiText('Group'))) : this.uiText('Group chat');
        }
        return this.uiText('Column');
    },

    _cvColTitleHtml(col) {
        const title = this.escapeHtml(this._cvColTitle(col));
        if (col.type !== 'pm' || !col.pubkey) return title;
        const pubkey = col.pubkey;
        const suffix = this.getPubkeySuffix(pubkey);
        const flairHtml = this.getFlairForUser(pubkey);
        const friendBadge = this.getFriendBadgeHtml(pubkey);
        const verifiedBadge = this.isVerifiedDeveloper(pubkey)
            ? `<span class="verified-badge" data-tip="${this.verifiedDeveloper.title}">✓</span>`
            : this.isVerifiedBot(pubkey)
                ? `<span class="verified-badge" data-tip="${this.verifiedBot.title}">✓</span>`
                : '';
        return `${window.NymSuffix.sqHtml(this._cvColTitle(col), suffix)}${flairHtml}${verifiedBadge}${friendBadge}`;
    },

    // A column title is otherwise composed only at build/navigate; pass [pubkey] to limit to that peer.
    _cvRefreshColumnTitles(pubkey) {
        if (!this._cvActive || !Array.isArray(this._cvColumns)) return;
        for (const col of this._cvColumns) {
            if (pubkey && !(col.type === 'pm' && col.pubkey === pubkey)) continue;
            if (!col.headerEl) continue;
            const titleEl = col.headerEl.querySelector('.cv-col-title');
            if (!titleEl) continue;
            const html = this._cvColTitleHtml(col);
            if (titleEl.innerHTML !== html) titleEl.innerHTML = html;
            if (typeof this._tintNick === 'function') this._tintNick(titleEl, col.type === 'pm' ? col.pubkey : '');
        }
        if (this._cvTabsOverlay && this._cvTabsOverlay.classList.contains('active')) {
            this._cvBuildTabsRows();
        }
    },

    _cvRowSelector: '.message[data-message-id], .me-message[data-message-id], .group-notice[data-message-id]',

    _cvRowsOf(listEl) {
        return Array.from(listEl.querySelectorAll(this._cvRowSelector)).filter((row) => !(row.classList && row.classList.contains('poll-message')));
    },

    // Columns are painted once then only appended to, so store fills that bypass displayMessage need reconciling.
    _cvColumnBehind(col) {
        if (!col || !col.listEl) return false;
        const isPM = col.type !== 'channel';
        const store = isPM
            ? this.getFilteredPMMessages(col.key)
            : this.getFilteredMessages(col.key);
        const pageSize = isPM ? this.pmPageSize : this.channelPageSize;
        const expected = Math.min(store.length, pageSize);
        const rows = this._cvRowsOf(col.listEl);
        if (rows.length < expected) return true;
        if (!rows.length || !store.length) return false;
        // Only repaint when pinned to the bottom so reconciling never yanks a column the user is reading.
        if (col._atBottom === false) return false;
        const newest = store[store.length - 1];
        const newestId = (newest.isPM && newest.nymMessageId) ? newest.nymMessageId : newest.id;
        return rows[rows.length - 1].dataset.messageId !== newestId;
    },

    // Idempotent and cheap when nothing changed.
    _cvReconcileColumns() {
        if (!this._cvActive || !Array.isArray(this._cvColumns)) return;
        for (const col of this._cvColumns) {
            if (typeof this._threadViewOccupies === 'function' &&
                this._threadViewOccupies(col.listEl)) continue;
            if (this._cvColumnBehind(col)) this._cvRenderColumn(col);
        }
    },

    // Coalesce bursts of reconcile requests during boot.
    _cvScheduleReconcile(delay = 150) {
        if (!this._cvActive) return;
        if (this._cvReconcileTimer) clearTimeout(this._cvReconcileTimer);
        this._cvReconcileTimer = setTimeout(() => {
            this._cvReconcileTimer = null;
            try { this._cvReconcileColumns(); } catch (_) { }
        }, delay);
    },

    _cvRenderColumn(col) {
        if (!col.listEl) return;
        const isPM = col.type !== 'channel';
        const place = col._atBottom === false ? this._cvReadingPlace(col) : null;
        this.renderMessagesWithVirtualScroll(col.listEl, col.key, false, isPM);
        if (place && this._cvRestoreReadingPlace(col, place)) return;
        if (col.scrollerEl) col.scrollerEl.scrollTop = 0;
        col._atBottom = true;
        this._cvMarkColumnRead(col.key);
    },

    _cvReadingPlace(col) {
        const sc = col.scrollerEl;
        if (!sc || typeof sc.getBoundingClientRect !== 'function') return null;
        const top = sc.getBoundingClientRect().top;
        for (const row of this._cvRowsOf(col.listEl)) {
            const r = row.getBoundingClientRect();
            if (r.bottom > top) return { id: row.dataset.messageId, y: r.top - top };
        }
        return null;
    },

    _cvRestoreReadingPlace(col, place) {
        const sc = col.scrollerEl;
        let row = null;
        for (const r of this._cvRowsOf(col.listEl)) {
            if (r.dataset.messageId === place.id) { row = r; break; }
        }
        if (!row) return false;
        sc.scrollTop += (row.getBoundingClientRect().top - sc.getBoundingClientRect().top) - place.y;
        col._atBottom = false;
        return true;
    },

    _cvRenderAll() {
        this._cvCancelPendingRender();
        const cols = [...this._cvColumns];
        if (!cols.length) return;

        this._cvRenderColumn(cols[0]);
        if (cols.length === 1) return;

        let i = 1;
        const step = () => {
            this._cvRenderRAF = null;
            if (!this._cvActive || i >= cols.length) return;
            const col = cols[i++];
            if (this._cvColumns.indexOf(col) !== -1 && !this._threadViewOccupies(col.listEl)) this._cvRenderColumn(col);
            this._cvRenderRAF = requestAnimationFrame(step);
        };
        this._cvRenderRAF = requestAnimationFrame(step);
    },

    _cvCancelPendingRender() {
        if (this._cvRenderRAF) {
            cancelAnimationFrame(this._cvRenderRAF);
            this._cvRenderRAF = null;
        }
    },

    _cvSubscribeChannel(channel, geohash) {
        const key = geohash || channel;
        if (!key) return;
        if (this.channels && !this.channels.has(key) && typeof this.addChannel === 'function') {
            this.addChannel(channel, geohash || '');
        }
        if (typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(key)) return;
        if (this.userJoinedChannels && geohash) this.userJoinedChannels.add(geohash);
        if (typeof this.channelRestoreFromD1 === 'function') this.channelRestoreFromD1(key);
        if (geohash) {
            if (typeof this.connectToGeoRelays === 'function') this.connectToGeoRelays(geohash);
            if (typeof this.startGeoRelayKeepAlive === 'function') this.startGeoRelayKeepAlive(geohash);
        }
        if (typeof this.ensureDefaultRelaysConnected === 'function') this.ensureDefaultRelaysConnected();
        if (typeof this.loadChannelFromRelays === 'function') {
            const channelType = (geohash && this.isValidGeohash(geohash)) ? 'geohash' : 'non-geohash';
            this.loadChannelFromRelays(key, channelType);
            if (typeof this._ensureChannelTypingSub === 'function') {
                this._ensureChannelTypingSub(key, channelType, true);
            }
        }
    },

    _cvFocusColumn(id) {
        const col = this._cvColumns.find(c => c.id === id);
        if (!col) return;
        if (typeof this._threadOnColumnFocus === 'function') this._threadOnColumnFocus(col.key);
        this._cvFocusedId = id;
        for (const c of this._cvColumns) c.el && c.el.classList.toggle('focused', c.id === id);
        this._cvRebuildPager();

        this._saveCurrentDraft && this._saveCurrentDraft();
        if (col.type === 'channel') {
            this.inPMMode = false; this.currentPM = null; this.currentGroup = null;
            this.currentChannel = col.channel; this.currentGeohash = col.geohash || '';
        } else if (col.type === 'pm') {
            this.inPMMode = true; this.currentPM = col.pubkey; this.currentGroup = null;
            this.currentChannel = null; this.currentGeohash = null;
        } else {
            this.inPMMode = true; this.currentGroup = col.groupId; this.currentPM = null;
            this.currentChannel = null; this.currentGeohash = null;
        }
        this.clearQuoteReply && this.clearQuoteReply();
        if (this.pendingEdit && this.cancelEditMessage) this.cancelEditMessage();
        this._cvSetComposeHeader(col);
        this._cvUpdateSidebarActive(col);
        this._restoreDraftForContext && this._restoreDraftForContext();
        this._cvMarkColumnRead(col.key);
        if (col.type === 'group' && typeof this._markVisibleGroupMessagesRead === 'function') {
            this._markVisibleGroupMessagesRead();
        } else if (col.type === 'channel' && typeof this.markVisibleChannelMessagesRead === 'function') {
            this.markVisibleChannelMessagesRead();
        }
        this._cvShowFocusedPage();
    },

    _cvShowFocusedPage() {
        const strip = this._cvStrip;
        if (!strip || !this._cvActive || window.innerWidth > 768) return;
        const idx = this._cvColumns.findIndex(c => c.id === this._cvFocusedId);
        const w = strip.clientWidth;
        if (idx < 0 || !w) return;
        const want = idx * w;
        if (Math.abs(strip.scrollLeft - want) >= 1) strip.scrollLeft = want;
    },

    _cvUpdateSidebarActive(col) {
        const channelItems = document.querySelectorAll('.channel-item');
        const pmItems = document.querySelectorAll('.pm-item');
        if (col.type === 'channel') {
            // Match on `geohash || channel`, the identity addChannel keys the sidebar on.
            const colId = col.geohash || col.channel;
            channelItems.forEach(i => i.classList.toggle('active', (i.dataset.geohash || i.dataset.channel) === colId));
            pmItems.forEach(i => i.classList.toggle('active', false));
        } else if (col.type === 'pm') {
            channelItems.forEach(i => i.classList.toggle('active', false));
            pmItems.forEach(i => i.classList.toggle('active', i.dataset.pubkey === col.pubkey));
        } else {
            channelItems.forEach(i => i.classList.toggle('active', false));
            pmItems.forEach(i => i.classList.toggle('active', i.dataset.groupId === col.groupId));
        }
    },

    _cvTypingKey(col) {
        if (col.type === 'group') return this.getGroupConversationKey(col.groupId);
        if (col.type === 'pm') return this.getPMConversationKey(col.pubkey);
        if (col.type === 'channel' && col.geohash) return `channel-${col.geohash}`;
        return null;
    },

    _cvTypingViewRoot(col) {
        const at = this.activeThread;
        if (!col || !this.threadsEnabled()) return null;
        if (at && at.ctx && at.ctx.storageKey === col.key) return at.rootId || null;
        const p = this._cvThreads && col.listEl ? this._cvThreads.get(col.listEl) : null;
        return p && p.ctx && p.ctx.storageKey === col.key ? (p.rootId || null) : null;
    },

    _cvRenderTyping() {
        const g = document.getElementById('typingIndicator');
        if (g) g.classList.remove('active');
        for (const col of this._cvColumns) {
            if (col.typingEl && typeof this._renderTypingInto === 'function') {
                this._renderTypingInto(col.typingEl, col.typingAvatarsEl, col.typingTextEl, this._cvTypingKey(col), this._cvTypingViewRoot(col));
            }
        }
    },

    _cvSetComposeHeader(col) {
        if (col.type === 'channel') {
            this._renderChannelTitle(col.channel, col.geohash || '');
            const shareBtn = document.getElementById('shareChannelBtn');
            if (shareBtn) shareBtn.style.display = 'block';
            const favBtn = document.getElementById('favoriteChannelBtn');
            if (favBtn) favBtn.style.display = '';
            if (this._refreshFavoriteChannelBtn) this._refreshFavoriteChannelBtn();
            if (this._refreshCallButtons) this._refreshCallButtons();
            if (this.updateUserList) this.updateUserList();
        } else if (col.type === 'pm') {
            this._renderPMHeader(col.nym, col.pubkey);
        } else if (col.type === 'group') {
            this._renderGroupHeader(col.groupId);
        }
    },

    _cvFocusedListEl() {
        const col = this._cvColumns && this._cvColumns.find(c => c.id === this._cvFocusedId);
        return col ? col.listEl : null;
    },

    _cvAttachColumnScroll(col) {
        this._readerTrack(col.scrollerEl);
        let pending = false;
        const handler = () => {
            const sc = col.scrollerEl;
            const distanceFromBottom = Math.abs(sc.scrollTop);
            const wasBottom = col._atBottom;
            col._atBottom = distanceFromBottom < 120 && !this._readerAwayOn(sc);
            if (col._atBottom && !wasBottom) this._cvMarkColumnRead(col.key);
            if (typeof this._threadOnScroll === 'function') this._threadOnScroll(col.listEl);
            const threadAway = typeof this._threadWinDetached === 'function' && this._threadWinDetached(col.listEl);
            if (col.scrollBtn) col.scrollBtn.classList.toggle('visible', threadAway || window.NymChatNav.bottomShown(distanceFromBottom, col.scrollBtn.classList.contains('visible')));
            const distanceFromTop = (sc.scrollHeight - sc.clientHeight) - distanceFromBottom;
            if (distanceFromTop <= 5 && !col._loadingOlder) {
                const isPM = col.type !== 'channel';
                const startMap = isPM ? this.pmRenderedStart : this.channelRenderedStart;
                const startIdx = startMap.get(col.key);
                if (startIdx !== undefined && startIdx > 0) {
                    col._loadingOlder = true;
                    this._cvLoadCtx = { container: col.listEl, scroller: col.scrollerEl };
                    requestAnimationFrame(() => {
                        if (isPM) this.loadOlderPMMessages(col.key);
                        else this.loadOlderChannelMessages(col.key);
                        this._cvLoadCtx = null;
                        col._loadingOlder = false;
                    });
                }
            }
        };
        col.scrollerEl.addEventListener('scroll', () => {
            if (pending) return;
            pending = true;
            requestAnimationFrame(() => { pending = false; handler(); });
        }, { passive: true });
    },

    _cvAttachDnd(col) {
        const header = col.headerEl;
        header.addEventListener('mousedown', (e) => {
            if (window.innerWidth <= 768 || e.button !== 0) return;
            if (e.target.closest('.cv-col-close, .cv-col-move, .cv-col-dots')) return;
            e.preventDefault();
            this._cvStartColumnDrag(col, e.clientX, e.clientY);
        });
    },

    _cvStartColumnDrag(col, startX, startY) {
        const el = col.el;
        const rect = el.getBoundingClientRect();
        const grabX = startX - rect.left, grabY = Math.min(startY - rect.top, 40);
        let dragging = false;
        let ghost = null;

        const onMove = (e) => {
            if (!dragging) {
                if (Math.abs(e.clientX - startX) < 5 && Math.abs(e.clientY - startY) < 5) return;
                dragging = true;
                el.classList.add('cv-dragging');
                ghost = el.cloneNode(true);
                ghost.classList.remove('cv-dragging');
                ghost.classList.add('cv-drag-ghost');
                const gl = ghost.querySelector('.cv-list');
                if (gl && col.scrollerEl) {
                    // Clone only the visible messages rather than the whole scrollback.
                    const scRect = col.scrollerEl.getBoundingClientRect();
                    const ghostKids = Array.from(gl.children);
                    Array.from(col.listEl.children).forEach((k, i) => {
                        const r = k.getBoundingClientRect();
                        if ((r.bottom <= scRect.top || r.top >= scRect.bottom) && ghostKids[i]) ghostKids[i].remove();
                    });
                }
                ghost.style.width = rect.width + 'px';
                ghost.style.height = rect.height + 'px';
                document.body.appendChild(ghost);
            }
            ghost.style.left = (e.clientX - grabX) + 'px';
            ghost.style.top = (e.clientY - grabY) + 'px';
            const addBtn = this._cvStrip.querySelector('.cv-add-column');
            const others = Array.from(this._cvStrip.querySelectorAll('.cv-column:not(.cv-dragging)'));
            let target = null;
            for (const c of others) {
                const r = c.getBoundingClientRect();
                if (e.clientX < r.left + r.width / 2) { target = c; break; }
            }
            this._cvStrip.insertBefore(el, target || addBtn || null);
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            if (ghost) ghost.remove();
            if (!dragging) return;
            el.classList.remove('cv-dragging');
            const ids = Array.from(this._cvStrip.querySelectorAll('.cv-column')).map(c => c.dataset.colId);
            this._cvColumns.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
            this._cvSaveLayout();
            this._cvRebuildHeaderDots();
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    },

    _cvOpenAddColumn() {
        if (this._cvStrip.querySelector('.cv-picker')) return;
        const panel = document.createElement('div');
        panel.className = 'cv-column cv-picker';
        panel.innerHTML =
            `<div class="cv-column-header"><span class="cv-col-title">${this.escapeHtml(this.uiText('Add a column'))}</span>` +
            `<button class="cv-col-close cv-picker-close" title="Cancel" aria-label="Cancel"><svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>` +
            `<div class="cv-picker-search"><input type="text" class="form-input cv-picker-input" placeholder="Search conversations…" autocomplete="off"></div>` +
            `<div class="cv-picker-list"></div>`;
        const addBtn = this._cvStrip.querySelector('.cv-add-column');
        this._cvStrip.insertBefore(panel, addBtn || null);
        if (addBtn) addBtn.style.display = 'none';

        const listEl = panel.querySelector('.cv-picker-list');
        const input = panel.querySelector('.cv-picker-input');
        const close = () => { panel.remove(); if (addBtn) addBtn.style.display = ''; };
        panel.querySelector('.cv-picker-close').addEventListener('click', close);

        const rows = this._cvAvailableConversations();
        const renderRows = (filter) => {
            const f = (filter || '').toLowerCase();
            listEl.innerHTML = '';
            const shown = rows.filter(r => !f || r.label.toLowerCase().includes(f));
            if (!shown.length) { listEl.innerHTML = '<div class="cv-picker-empty">No conversations</div>'; return; }
            for (const r of shown) {
                const row = document.createElement('button');
                row.className = 'cv-picker-row';
                row.type = 'button';
                row.innerHTML = `<span class="cv-picker-row-icon">${r.icon}</span><span class="cv-picker-row-label ${this._cvNameTint(r.desc)}">${r.html || this.escapeHtml(r.label)}</span>`;
                row.addEventListener('click', () => {
                    this.cvAddColumn(r.desc, { focus: true });
                    close();
                    this._cvScrollToIndex(this._cvColumns.length - 1);
                });
                listEl.appendChild(row);
            }
        };
        renderRows('');
        input.addEventListener('input', () => renderRows(input.value));
        setTimeout(() => input.focus(), 30);
        this._cvScrollToEnd();
    },

    _cvAvailableConversations() {
        const open = new Set(this._cvColumns.map(c => c.key));
        const out = [];
        if (this.channels && !(this.settings && this.settings.groupChatPMOnlyMode)) {
            for (const [, ch] of this.channels) {
                const desc = { type: 'channel', channel: ch.channel, geohash: ch.geohash || '' };
                if (open.has(this._cvColKey(desc)) || this._cvDescHidden(desc, true)) continue;
                out.push({ label: `#${ch.geohash || ch.channel}`, icon: this._channelGlyphSvg(!!this.channelGeohashKey(ch.channel, ch.geohash), 16), desc });
            }
        }
        if (this.pmConversations) {
            for (const [pubkey, conv] of this.pmConversations) {
                const desc = { type: 'pm', pubkey, nym: conv.nym };
                if (open.has(this._cvColKey(desc)) || this._cvDescHidden(desc, false)) continue;
                const src = this.getAvatarUrl(pubkey);
                const named = !!conv.nym;
                out.push({
                    label: named ? `${this.stripPubkeySuffix(conv.nym)}${window.NymSuffix.suffixOf(pubkey)}` : this.uiText('Private message'),
                    html: named ? this.formatNymWithPubkey(conv.nym, pubkey) : '',
                    icon: `<img class="avatar-pm" src="${this.escapeHtml(src)}" data-avatar-pubkey="${this._safePubkey(pubkey)}" alt="" width="20" height="20">`,
                    desc,
                });
            }
        }
        if (this.groupConversations) {
            for (const [groupId, g] of this.groupConversations) {
                const desc = { type: 'group', groupId };
                if (open.has(this._cvColKey(desc))) continue;
                const gsrc = g.avatar && !(typeof this._groupMetaHidden === 'function' && this._groupMetaHidden(g, 'avatar'))
                    ? this._profileMediaUrl(g.avatar) : null;
                const gicon = gsrc
                    ? `<img class="avatar-pm" src="${this.escapeHtml(gsrc)}" alt="" width="20" height="20">`
                    : '◧';
                out.push({ label: (typeof this._groupLabel === 'function' ? this._groupLabel(g) : (g.name || this.uiText('Group'))), icon: gicon, desc });
            }
        }
        return out;
    },

    _cvRebuildHeaderDots() {
        const n = this._cvColumns.length;
        this._cvColumns.forEach((col, idx) => {
            const dotsEl = col.headerEl && col.headerEl.querySelector('.cv-col-dots');
            if (!dotsEl) return;
            while (dotsEl.children.length > n) dotsEl.lastElementChild.remove();
            while (dotsEl.children.length < n) dotsEl.appendChild(document.createElement('span'));
            for (let i = 0; i < n; i++) {
                const want = i === idx ? 'cv-hdot active' : 'cv-hdot';
                if (dotsEl.children[i].className !== want) dotsEl.children[i].className = want;
            }
        });
        this._cvRebuildPager();
    },

    _cvRebuildPager() {
        const pager = this._cvPager;
        if (!pager) return;
        const n = this._cvColumns.length;
        if (n <= 1) { pager.classList.remove('show'); pager.innerHTML = ''; return; }
        let html = '';
        for (const col of this._cvColumns) html += `<span class="cv-pdot${col.id === this._cvFocusedId ? ' active' : ''}"></span>`;
        pager.innerHTML = html;
        pager.classList.add('show');
    },

    _cvOpenTabsView() {
        const overlay = this._cvTabsOverlay || this._cvBuildTabsView();
        this._cvBuildTabsRows();
        overlay.classList.add('open');
    },

    _cvCloseTabsView() {
        if (this._cvTabsOverlay) this._cvTabsOverlay.classList.remove('open');
    },

    _cvBuildTabsView() {
        const overlay = document.createElement('div');
        overlay.className = 'cv-tabs-overlay';
        overlay.setAttribute('data-sheet', '');
        overlay.innerHTML =
            '<div class="cv-tabs-sheet">' +
            '<div class="cv-tabs-head" data-sheet-handle><span>Columns</span>' +
            '<button class="cv-tabs-close" data-sheet-close aria-label="Close"><svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2" fill="none"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>' +
            '<div class="cv-tabs-list"></div>' +
            '<button class="cv-tabs-add">+ Add column</button>' +
            '</div>';
        document.body.appendChild(overlay);
        this._cvTabsOverlay = overlay;

        overlay.addEventListener('click', (e) => {
            if (e.target === overlay || e.target.closest('.cv-tabs-close')) { this._cvCloseTabsView(); return; }
            if (e.target.closest('.cv-tabs-add')) { this._cvCloseTabsView(); this._cvOpenAddColumn(); return; }
            if (e.target.closest('.cv-tab-handle')) return;
            const rm = e.target.closest('.cv-tab-close');
            if (rm) {
                const row = rm.closest('.cv-tab');
                if (row) { this.cvRequestRemoveColumn(row.dataset.colId); setTimeout(() => { if (this._cvTabsOverlay && this._cvTabsOverlay.classList.contains('open')) this._cvBuildTabsRows(); }, 0); }
                return;
            }
            const row = e.target.closest('.cv-tab');
            if (row) {
                this._cvCloseTabsView();
                this._cvSwitchToColumn(row.dataset.colId);
            }
        });

        this._cvSetupTabsDrag(overlay.querySelector('.cv-tabs-list'));
        return overlay;
    },

    // Reconcile rows so reused ones keep their avatar <img> without reloading.
    _cvBuildTabsRows() {
        const listEl = this._cvTabsOverlay && this._cvTabsOverlay.querySelector('.cv-tabs-list');
        if (!listEl) return;
        const existing = new Map();
        listEl.querySelectorAll('.cv-tab').forEach(r => existing.set(r.dataset.colId, r));
        let prev = null;
        this._cvColumns.forEach((col) => {
            let row = existing.get(col.id);
            if (row) {
                existing.delete(col.id);
            } else {
                row = document.createElement('div');
                row.dataset.colId = col.id;
                row.innerHTML =
                    `<span class="cv-tab-handle" title="Drag to reorder"><svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="9" cy="6" r="1.4"/><circle cx="15" cy="6" r="1.4"/><circle cx="9" cy="12" r="1.4"/><circle cx="15" cy="12" r="1.4"/><circle cx="9" cy="18" r="1.4"/><circle cx="15" cy="18" r="1.4"/></svg></span>` +
                    `<span class="cv-tab-icon">${this._cvColIcon(col)}</span>` +
                    `<span class="cv-tab-title"></span>` +
                    `<button class="cv-tab-close" aria-label="Remove column"><svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>`;
            }
            row.className = 'cv-tab' + (col.id === this._cvFocusedId ? ' active' : '');
            const titleEl = row.querySelector('.cv-tab-title');
            if (titleEl) titleEl.className = `cv-tab-title ${this._cvNameTint(col)}`.trim();
            const title = this._cvColTitleHtml(col);
            if (titleEl && titleEl.innerHTML !== title) titleEl.innerHTML = title;
            const ref = prev ? prev.nextSibling : listEl.firstChild;
            if (row !== ref) listEl.insertBefore(row, ref);
            prev = row;
        });
        existing.forEach(r => r.remove());
    },

    _cvSetupTabsDrag(listEl) {
        let dragRow = null;
        const onMove = (clientY) => {
            const rows = Array.from(listEl.querySelectorAll('.cv-tab:not(.cv-dragging)'));
            for (const r of rows) {
                const rect = r.getBoundingClientRect();
                if (clientY < rect.top + rect.height / 2) { listEl.insertBefore(dragRow, r); return; }
            }
            listEl.appendChild(dragRow);
        };
        const start = (handle) => {
            dragRow = handle.closest('.cv-tab');
            if (!dragRow) return false;
            dragRow.classList.add('cv-dragging');
            return true;
        };
        const end = () => {
            if (!dragRow) return;
            dragRow.classList.remove('cv-dragging');
            dragRow = null;
            const ids = Array.from(listEl.querySelectorAll('.cv-tab')).map(r => r.dataset.colId);
            this._cvColumns.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
            const addBtn = this._cvStrip.querySelector('.cv-add-column');
            for (const c of this._cvColumns) this._cvStrip.insertBefore(c.el, addBtn || null);
            this._cvSaveLayout();
            this._cvRebuildHeaderDots();
        };
        listEl.addEventListener('touchstart', (e) => {
            const h = e.target.closest('.cv-tab-handle');
            if (h && start(h)) e.preventDefault();
        }, { passive: false });
        listEl.addEventListener('touchmove', (e) => {
            if (!dragRow) return;
            e.preventDefault();
            onMove(e.touches[0].clientY);
        }, { passive: false });
        listEl.addEventListener('touchend', () => end());
        listEl.addEventListener('touchcancel', () => end());
        listEl.addEventListener('mousedown', (e) => {
            const h = e.target.closest('.cv-tab-handle');
            if (!h || !start(h)) return;
            e.preventDefault();
            const mm = (ev) => onMove(ev.clientY);
            const mu = () => { document.removeEventListener('mousemove', mm); document.removeEventListener('mouseup', mu); end(); };
            document.addEventListener('mousemove', mm);
            document.addEventListener('mouseup', mu);
        });
    },

    _cvScrollToIndex(idx) {
        if (!this._cvStrip || idx < 0 || idx >= this._cvColumns.length) return;
        const col = this._cvColumns[idx];
        if (!col || !col.el) return;
        if (window.innerWidth <= 768) {
            this._cvStrip.scrollLeft = idx * this._cvStrip.clientWidth;
            return;
        }
        // Desktop: only scroll when the target is partly off-screen, never nudge a fully visible column.
        const strip = this._cvStrip;
        const cr = col.el.getBoundingClientRect();
        const sr = strip.getBoundingClientRect();
        if (cr.left < sr.left) strip.scrollBy({ left: cr.left - sr.left - 12, behavior: 'smooth' });
        else if (cr.right > sr.right) strip.scrollBy({ left: cr.right - sr.right + 12, behavior: 'smooth' });
    },

    _cvScrollToEnd() {
        if (this._cvStrip) this._cvStrip.scrollTo({ left: this._cvStrip.scrollWidth, behavior: 'smooth' });
    },

    _cvDescForSave(col) {
        if (col.type === 'channel') return { type: 'channel', channel: col.channel, geohash: col.geohash || '' };
        if (col.type === 'pm') return { type: 'pm', pubkey: col.pubkey, nym: col.nym };
        return { type: 'group', groupId: col.groupId };
    },

    _cvSaveLayout() {
        if (typeof this._colEnsure === 'function') this._colEnsure();
        const data = this._cvColumns.map(c => this._cvDescForSave(c));
        const prev = Array.isArray(this.columnsLayout) ? this.columnsLayout : [];
        const changed = JSON.stringify(data) !== JSON.stringify(prev);
        const quiet = changed && this._cvQuietLayoutChange(prev, data);
        try { localStorage.setItem('nym_columns_layout', JSON.stringify(data)); } catch (_) { }
        this.columnsLayout = data;
        if (quiet) {
            if (!this._applyingRemoteSettings && typeof this._prefStampSet === 'function') this._prefStampSet('columnsLayout', Date.now());
        } else if (changed && typeof this.notePrefChanged === 'function') this.notePrefChanged('columnsLayout');
        if (typeof this._colNote === 'function') this._colNote(data);
        if (!quiet && typeof this._saveSettingsOrHold === 'function') this._saveSettingsOrHold();
    },

    _cvQuietLayoutChange(prev, next) {
        if (typeof this._readMarkQuiet !== 'function') return false;
        const quietKeys = (list) => JSON.stringify(list.filter(d => d && d.type === 'pm' && this._readMarkQuiet(d.pubkey)).map(d => d.pubkey).sort());
        return quietKeys(prev) !== quietKeys(next);
    },

    _cvApplySyncedLayout() {
        if (!this._cvActive) return;
        const want = [];
        for (const d of (Array.isArray(this.columnsLayout) ? this.columnsLayout : [])) {
            const desc = this._cvNormaliseDesc(d);
            const key = desc && !this._cvDescGone(desc) && this._cvColKey(desc);
            if (key && !want.some(w => w.key === key)) want.push({ key, desc });
        }
        if (!want.length) { this.cvResetColumns({ fromSync: true }); return; }
        const keys = want.map(w => w.key);
        if (keys.join('\n') === this._cvColumns.map(c => c.key).join('\n')) return;
        const focused = this._cvColumns.find(c => c.id === this._cvFocusedId);
        const focusAt = Math.max(0, this._cvColumns.indexOf(focused));
        for (const c of [...this._cvColumns]) {
            if (keys.includes(c.key)) continue;
            if (typeof this._threadDropIn === 'function') this._threadDropIn(c.listEl);
            this._cvKeyToList.delete(c.key);
            if (c._observer) c._observer.disconnect();
            if (c.el) c.el.remove();
            this._cvColumns.splice(this._cvColumns.indexOf(c), 1);
            if (this._cvPrimaryId === c.id) this._cvPrimaryId = null;
        }
        for (const w of want) {
            if (!this._cvColumns.some(c => c.key === w.key)) this.cvAddColumn(w.desc, { save: false, focus: false });
        }
        this._cvColumns.sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key));
        const addBtn = this._cvStrip && this._cvStrip.querySelector('.cv-add-column');
        if (this._cvStrip) for (const c of this._cvColumns) if (c.el) this._cvStrip.insertBefore(c.el, addBtn || null);
        if (!this._cvPrimaryId) {
            const ch = this._cvColumns.find(c => c.type === 'channel');
            this._cvPrimaryId = ch ? ch.id : null;
        }
        const keep = (focused && this._cvColumns.includes(focused)) ? focused : this._cvColumns[Math.min(focusAt, this._cvColumns.length - 1)];
        if (keep && keep !== focused) this._cvFocusColumn(keep.id);
        this._cvRebuildHeaderDots();
        this._cvRecheckShown();
    },

    _cvLoadLayout() {
        if (Array.isArray(this.columnsLayout) && this.columnsLayout.length) return this.columnsLayout;
        try {
            const raw = localStorage.getItem('nym_columns_layout');
            if (raw) return JSON.parse(raw);
        } catch (_) { }
        return null;
    },

});

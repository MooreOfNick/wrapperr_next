/*
 * Wrapperr story player.
 *
 * Turns the statistics reply (global `results`) and the admin's customisation
 * (global `functions`) into a full-screen, tap-through sequence of animated
 * slides with theme music, in the spirit of year-end "wrapped" recaps.
 *
 *   tap right / → / space   next slide
 *   tap left / ←            previous slide
 *   press and hold          pause
 *   M                       mute
 */
(function () {
    'use strict';

    // ------------------------------------------------------------------
    // Small helpers
    // ------------------------------------------------------------------

    var REDUCED_MOTION = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function esc(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // Parse a computed CSS colour ("rgb(...)", "rgba(...)" or "color(srgb ...)") into [r, g, b].
    function parseColor(value) {
        var m = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(value || '');
        if (m) { return [m[1], m[2], m[3]].map(function (v) { return Math.round(parseFloat(v) * 255); }); }
        m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(value || '');
        if (m) { return [m[1], m[2], m[3]].map(function (v) { return Math.round(parseFloat(v)); }); }
        return [255, 255, 255];
    }

    function hl(value) { return '<span class="hl">' + esc(value) + '</span>'; }

    // Replace {placeholders} with highlighted values, then the standard ones.
    function fill(template, values) {
        var out = String(template || '');
        Object.keys(values || {}).forEach(function (key) {
            out = out.split(key).join(values[key]);
        });
        return ReplaceStandardStrings(out);
    }

    function hue(text) {
        var h = 0;
        text = String(text || '');
        for (var i = 0; i < text.length; i++) { h = (h * 31 + text.charCodeAt(i)) % 360; }
        return h;
    }

    function initials(text) {
        var words = String(text || '?').replace(/^(the|a|an)\s+/i, '').split(/\s+/).filter(Boolean);
        var letters = words.slice(0, 2).map(function (w) { return w.charAt(0); }).join('');
        return letters.toUpperCase() || '?';
    }

    function minutesOf(seconds) { return Math.round((seconds || 0) / 60); }

    function compactTime(seconds) { return seconds_to_time(seconds || 0, true); }

    function currentYear() {
        try { return String(results.date).split('-')[0]; } catch (e) { return String(new Date().getFullYear()); }
    }

    function userName() {
        try { return results.user.friendlyname || results.user.name || ''; } catch (e) { return ''; }
    }

    function delay(seconds, extraStyle) { return ' style="--d:' + seconds.toFixed(2) + 's;' + (extraStyle || '') + '"'; }

    function postersOn() { return !!(functions && functions.enable_posters); }

    function hasPoster(entry) {
        return postersOn() && entry && entry.thumb && entry.rating_key && entry.tautulli_server_hash;
    }

    function poster(entry, className, extraStyle) {
        return posterImgTag(entry.tautulli_server_hash, entry.rating_key, entry.thumb, {
            className: className, alt: 'Poster', fallback: 'hide', style: extraStyle || ''
        });
    }

    function ok(section) { return section && !section.error && section.data; }

    // --- Share-card helpers (see share_card.js) ---------------------------

    function posterUrl(entry) {
        return hasPoster(entry) ? api_url + 'get/poster/' + entry.tautulli_server_hash + '/' + entry.rating_key + '.jpg' : null;
    }

    function plainText(html) {
        var div = document.createElement('div');
        div.innerHTML = html;
        return div.textContent.replace(/\s+/g, ' ').trim();
    }

    function cardBase(kind) {
        return { kind: kind, app: application_name, year: currentYear(), user: userName() };
    }

    // ------------------------------------------------------------------
    // Entry descriptions by kind
    // ------------------------------------------------------------------

    function entryTitle(entry, kind) {
        switch (kind) {
            case 'show': return entry.grandparent_title;
            case 'album': return entry.parent_title;
            case 'artist': return entry.grandparent_title;
            case 'user': return entry.user;
            default: return entry.title;
        }
    }

    function entrySub(entry, kind) {
        var parts = [];
        if (kind === 'track' || kind === 'album') { parts.push(esc(entry.original_title || entry.grandparent_title)); }
        if (kind === 'movie' && entry.year) { parts.push(esc(entry.year)); }
        if (entry.duration) { parts.push(esc(compactTime(entry.duration))); }
        if (entry.plays) { parts.push(esc(play_plays(entry.plays))); }
        return parts.join(' · ');
    }

    function audioFor(entry, kind) {
        if (!entry) { return null; }
        switch (kind) {
            case 'movie': return { kind: 'movie', title: entry.title, year: entry.year || '' };
            case 'show': return { kind: 'show', title: entry.grandparent_title, server_hash: entry.tautulli_server_hash || '', rating_key: entry.rating_key || '' };
            case 'track': return { kind: 'track', title: entry.title, artist: entry.original_title || entry.grandparent_title };
            case 'album': return { kind: 'album', title: entry.parent_title, artist: entry.grandparent_title };
            case 'artist': return { kind: 'artist', artist: entry.grandparent_title };
        }
        return null;
    }

    // Pick the list order the admin configured and whether a toggle is offered.
    function listChoice(byDuration, byPlays) {
        var both = functions.stats_order_by_plays !== false && functions.stats_order_by_duration !== false;
        var mode = functions.stats_order_by_duration !== false ? 'duration' : 'plays';
        return {
            lists: { duration: byDuration || [], plays: byPlays || [] },
            mode: mode,
            toggle: both,
            items: (mode === 'duration' ? byDuration : byPlays) || []
        };
    }

    // ------------------------------------------------------------------
    // Markup builders
    // ------------------------------------------------------------------

    var GLYPHS = {
        film: '<svg viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-width="3"><circle cx="50" cy="50" r="44"/><circle cx="50" cy="50" r="7"/><circle cx="50" cy="24" r="10"/><circle cx="50" cy="76" r="10"/><circle cx="24" cy="50" r="10"/><circle cx="76" cy="50" r="10"/></svg>',
        tv: '<svg viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-width="3"><rect x="8" y="24" width="84" height="56" rx="8"/><path d="M36 8l14 16 14-16M30 92h40"/></svg>',
        note: '<svg viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-width="3"><path d="M38 76V20l46-10v56"/><circle cx="26" cy="76" r="12"/><circle cx="72" cy="66" r="12"/></svg>',
        globe: '<svg viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-width="3"><circle cx="50" cy="50" r="42"/><ellipse cx="50" cy="50" rx="18" ry="42"/><path d="M8 50h84M14 30h72M14 70h72"/></svg>'
    };

    function glyph(name) {
        return '<div class="section-glyph" style="color:rgba(255,255,255,.08)">' + (GLYPHS[name] || '') + '</div>';
    }

    function bg(extra) {
        return '<div class="slide-bg grain"><div class="blob b1"></div><div class="blob b2"></div><div class="blob b3"></div>' + (extra || '') + '</div>';
    }

    function section(theme, classes, background, content) {
        return '<section class="slide theme-' + theme + ' ' + (classes || '') + '">' +
            background + '<div class="slide-content">' + content + '</div></section>';
    }

    function countUp(target, opts) {
        opts = opts || {};
        return '<span data-count="' + Math.round(target) + '"' +
            (opts.from != null ? ' data-from="' + Math.round(opts.from) + '"' : '') +
            (opts.plain ? ' data-plain="1"' : '') + '>' +
            (opts.plain ? Math.round(target) : number_with_spaces(Math.round(target))) + '</span>';
    }

    function thumb(entry, kind) {
        if ((kind === 'movie' || kind === 'show') && hasPoster(entry)) {
            return '<span class="thumb">' + poster(entry, '') + '</span>';
        }
        var title = entryTitle(entry, kind);
        var round = (kind === 'artist' || kind === 'user' || kind === 'track' || kind === 'album');
        return '<span class="thumb' + (round ? ' sq' : '') + '" style="--h:' + hue(title) + ';display:grid;place-items:center;font-weight:900;font-size:.8em' +
            (kind === 'artist' || kind === 'user' ? ';border-radius:50%' : '') + '">' + esc(initials(title)) + '</span>';
    }

    function isMe(entry) {
        if (!entry || !results.user) { return false; }
        return entry.user === results.user.name || (results.user.friendlyname && entry.user === results.user.friendlyname);
    }

    function listItems(items, kind, start) {
        start = start || 0;
        var html = '';
        items.forEach(function (entry, i) {
            html += '<li class="rv-right' + (kind === 'user' && isMe(entry) ? ' me' : '') + '"' + delay(0.25 + i * 0.07) + '>' +
                '<span class="rank">' + (start + i + 1) + '</span>' + thumb(entry, kind) +
                '<span class="txt"><span class="t">' + esc(entryTitle(entry, kind)) + '</span>' +
                '<span class="s">' + entrySub(entry, kind) + '</span></span></li>';
        });
        return html;
    }

    function sortToggle(choice) {
        if (!choice.toggle) { return ''; }
        return '<div class="toggle" data-interactive>' +
            '<button data-sort="duration" class="' + (choice.mode === 'duration' ? 'on' : '') + '" title="' + esc(functions.wrapperr_sort_duration) + '" aria-label="' + esc(functions.wrapperr_sort_duration) + '">' + ICONS.clock + '</button>' +
            '<button data-sort="plays" class="' + (choice.mode === 'plays' ? 'on' : '') + '" title="' + esc(functions.wrapperr_sort_plays) + '" aria-label="' + esc(functions.wrapperr_sort_plays) + '">' + ICONS.play + '</button>' +
            '</div>';
    }

    // ------------------------------------------------------------------
    // Slide factories. Each returns { html, duration, audio, onEnter, ... }
    // duration 0 means the slide waits for the viewer.
    // ------------------------------------------------------------------

    function introSlide(defaultAudio) {
        var year = currentYear();
        var unit = '';
        for (var i = 0; i < 6; i++) { unit += '<span>' + esc(year) + '</span><span class="solid">' + esc(year) + '</span>'; }
        var rows = '';
        for (var r = 0; r < 5; r++) { rows += '<div class="marquee-row">' + unit + unit + '</div>'; }

        var content =
            '<div class="kicker rv"' + delay(0.1) + '>' + esc(application_name) + ' · ' + esc(year) + ' Wrapped</div>' +
            '<h1 class="display xl rv-mask"' + delay(0.25) + '>' + ReplaceStandardStrings(functions.stats_intro_title) + '</h1>' +
            '<p class="lede rv"' + delay(0.6) + '>' + ReplaceStandardStrings(functions.stats_intro_subtitle) + '</p>' +
            '<div class="rv-pop"' + delay(0.9) + '><button class="play-cta" data-action="start"><span class="disc"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>Play my Wrapped</button></div>' +
            '<div class="hint rv"' + delay(1.2) + '>Tap to continue · hold to pause</div>';

        return {
            id: 'intro', duration: 0, audio: defaultAudio,
            html: section('violet', 'center', bg('<div class="marquee-stack">' + rows + '</div>'), content)
        };
    }

    function totalSlide(parts) {
        var total = parts.reduce(function (sum, p) { return sum + p.seconds; }, 0);
        if (total <= 0) { return null; }

        var colors = ['#fde047', '#fb7185', '#67e8f9'];
        var bar = '', legend = '';
        parts.forEach(function (p, i) {
            if (p.seconds <= 0) { return; }
            var pct = (p.seconds / total * 100).toFixed(2);
            bar += '<span style="width:' + pct + '%;background:' + colors[i] + ';--d:' + (0.9 + i * 0.25) + 's"></span>';
            legend += '<span><i style="background:' + colors[i] + '"></i>' + esc(p.label) + ' <b>' + esc(compactTime(p.seconds)) + '</b></span>';
        });

        var days = total / 86400;
        var content =
            '<div class="kicker rv"' + delay(0.1) + '>Your year in minutes</div>' +
            '<div class="mega rv-pop"' + delay(0.25) + '>' + countUp(minutesOf(total)) + '</div>' +
            '<div class="unit rv"' + delay(0.45) + '>minutes of watching &amp; listening</div>' +
            '<p class="lede rv"' + delay(0.7) + '>That\'s ' + hl(seconds_to_time(total, false)) +
            (days >= 1 ? ' — about ' + hl(Math.round(days * 10) / 10 + ' ' + (days >= 2 ? functions.wrapperr_day_plural : functions.wrapperr_day)) + ' of non-stop ' + esc(application_name) + '.' : '.') + '</p>' +
            '<div class="split-bar rv"' + delay(0.8) + '>' + bar + '</div>' +
            '<div class="legend rv"' + delay(1.1) + '>' + legend + '</div>';

        var share = function () {
            var spec = cardBase('minutes');
            spec.minutes = number_with_spaces(minutesOf(total));
            spec.unit = 'minutes of watching & listening';
            spec.line = days >= 1 ? 'That\'s about ' + (Math.round(days * 10) / 10) + ' ' + (days >= 2 ? functions.wrapperr_day_plural : functions.wrapperr_day) + ' of non-stop ' + application_name + '.' : '';
            spec.parts = [];
            parts.forEach(function (p, i) {
                if (p.seconds > 0) { spec.parts.push({ label: p.label, value: compactTime(p.seconds), fraction: p.seconds / total, color: colors[i] }); }
            });
            return spec;
        };

        return { id: 'total', duration: 8000, share: share, html: section('ember', '', bg(), content) };
    }

    function noneSlide(theme, title, subtitle, subsub, glyphName) {
        var content =
            '<h2 class="display rv-mask"' + delay(0.1) + '>' + ReplaceStandardStrings(title) + '</h2>' +
            '<p class="lede rv"' + delay(0.45) + '>' + ReplaceStandardStrings(subtitle) + '</p>' +
            '<p class="fine rv"' + delay(0.7) + '>' + ReplaceStandardStrings(subsub) + '</p>';
        return { duration: 6000, html: section(theme, '', bg(glyph(glyphName)), content) };
    }

    function posterWall(entries) {
        var withPosters = entries.filter(hasPoster);
        if (withPosters.length < 3) { return ''; }
        var row = function (offset) {
            var imgs = '';
            for (var i = 0; i < 8; i++) { imgs += poster(withPosters[(i + offset) % withPosters.length], ''); }
            return '<div class="row">' + imgs + imgs + '</div>';
        };
        return '<div class="poster-wall">' + row(0) + row(3) + row(5) + '</div>';
    }

    function openerSlide(o) {
        var extras = (o.wall ? posterWall(o.wall) : '') || o.art || '';
        var content =
            '<div class="kicker rv"' + delay(0.1) + '>' + ReplaceStandardStrings(o.kicker) + '</div>' +
            '<div class="mega rv-pop"' + delay(0.25) + '>' + countUp(o.count) + '</div>' +
            '<h2 class="display sm rv"' + delay(0.55) + '>' + o.subtitle + '</h2>' +
            (o.subsub ? '<p class="fine rv"' + delay(0.8) + '>' + o.subsub + '</p>' : '') +
            (o.spent ? '<p class="lede rv"' + delay(1.05) + '>' + o.spent + '</p>' : '') +
            (o.after || '');
        return { duration: 7500, audio: o.audio, html: section(o.theme, '', bg(extras || glyph(o.glyph)), content) };
    }

    function heroSlide(o) {
        var entry = o.entry, kind = o.kind;
        var title = entryTitle(entry, kind);
        var art, backdrop = '';

        if ((kind === 'movie' || kind === 'show') && hasPoster(entry)) {
            art = '<div class="hero-poster-wrap rv-tilt"' + delay(0.15) + '><span class="rank-badge">1</span>' + poster(entry, 'hero-poster') + '</div>';
            backdrop = poster(entry, 'backdrop-img');
        } else {
            art = '<div class="title-card ' + (kind === 'artist' ? 'round' : '') + ' rv-tilt" style="--h:' + hue(title) + ';--d:.15s">' +
                (kind === 'artist' ? esc(initials(title)) : esc(title)) + '</div>';
        }

        var meta = '';
        if (entry.plays) { meta += '<span class="chip">▶ <b>' + esc(number_with_spaces(entry.plays)) + '</b> ' + esc(entry.plays == 1 ? functions.wrapperr_play : functions.wrapperr_play_plural) + '</span>'; }
        if (entry.duration) { meta += '<span class="chip">⏱ <b>' + esc(compactTime(entry.duration)) + '</b></span>'; }
        if (kind === 'movie' && entry.year) { meta += '<span class="chip">' + esc(entry.year) + '</span>'; }

        var content = art +
            '<div class="kicker rv"' + delay(0.55) + '>' + esc(o.kicker) + '</div>' +
            '<h2 class="display md rv-mask"' + delay(0.7) + '>' + esc(title) + '</h2>' +
            (o.sub ? '<p class="fine rv"' + delay(0.85) + '>' + o.sub + '</p>' : '') +
            '<div class="meta-row rv"' + delay(1) + '>' + meta + '</div>';

        var share = function () {
            var spec = cardBase('hero');
            var noun = { movie: 'movie', show: 'show', artist: 'artist' }[kind] || kind;
            spec.kicker = 'My #1 ' + noun + ' of ' + currentYear();
            spec.title = title;
            spec.round = kind === 'artist';
            spec.posterUrl = (kind === 'movie' || kind === 'show') ? posterUrl(entry) : null;
            spec.sub = kind === 'movie' && entry.year ? String(entry.year) : '';
            spec.meta = [];
            if (entry.plays) { spec.meta.push(play_plays(entry.plays)); }
            if (entry.duration) { spec.meta.push(compactTime(entry.duration)); }
            return spec;
        };

        return {
            duration: 9000, audio: o.audio, tint: !!backdrop, share: share,
            html: section(o.theme, 'center tinted', bg(backdrop), content)
        };
    }

    function listSlide(o) {
        var choice = o.choice;
        var compact = choice.items.length > 7 ? ' compact' : '';
        var content =
            '<div class="list-head rv"' + delay(0.05) + '><div>' +
            (o.kicker ? '<div class="kicker">' + esc(o.kicker) + '</div>' : '') +
            '<h2 class="display md">' + ReplaceStandardStrings(o.title) + '</h2></div>' + sortToggle(choice) + '</div>' +
            '<ol class="top-list' + compact + '">' + listItems(choice.items, o.kind) + '</ol>';
        return {
            duration: 6000 + Math.min(choice.items.length, 10) * 600,
            audio: o.audio, list: { choice: choice, kind: o.kind },
            html: section(o.theme, '', bg(), content)
        };
    }

    function completionSlide(percent, single) {
        var str = String(percent);
        if (str.indexOf('.') !== -1) { str = str.split('.')[0] + '.' + str.split('.')[1].slice(0, 1); }
        var r = 90, c = 2 * Math.PI * r;
        var off = (c * (1 - Math.max(0, Math.min(100, percent)) / 100)).toFixed(1);
        var title = single ? functions.get_user_movie_stats_movie_completion_title : functions.get_user_movie_stats_movie_completion_title_plural;

        var content =
            '<div class="ring rv-pop"' + delay(0.1) + '>' +
            '<svg viewBox="0 0 200 200"><defs><linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="var(--accent)"/></linearGradient></defs>' +
            '<circle class="track" cx="100" cy="100" r="' + r + '"/><circle class="bar" cx="100" cy="100" r="' + r + '" style="--off:' + off + '"/></svg>' +
            '<div class="center"><div><div class="mega">' + countUp(Math.round(percent), { plain: true }) + '<span style="font-size:.45em">%</span></div></div></div></div>' +
            '<h2 class="display sm rv"' + delay(0.6) + '>' + fill(title, { '{movie_finish_percent}': hl(str) }) + '</h2>' +
            '<p class="fine rv"' + delay(0.9) + '>' + ReplaceStandardStrings(functions.get_user_movie_stats_movie_completion_subtitle) + '</p>';
        return { duration: 7500, html: section('mint', 'center', bg(), content) };
    }

    function pausedSlide(paused, single) {
        var content;
        if (paused.paused_counter > 0) {
            var label = hl(paused.title) + (paused.year ? ' (' + esc(paused.year) + ')' : '');
            var title = single ? functions.get_user_movie_stats_pause_title_one : functions.get_user_movie_stats_pause_title;
            var sub = single ? functions.get_user_movie_stats_pause_subtitle_one : functions.get_user_movie_stats_pause_subtitle;
            content =
                (hasPoster(paused) ? '<div class="rv-drop"' + delay(0.1, 'align-self:center;width:100%;display:flex;justify-content:center') + '>' + poster(paused, 'small-poster') + '</div>'
                    : '<div class="pause-glyph rv-pop"' + delay(0.1) + '><i></i><i></i></div>') +
                '<h2 class="display sm rv"' + delay(0.45) + '>' + fill(title, { '{movie_title}': label }) + '</h2>' +
                '<p class="lede rv"' + delay(0.75) + '>' + fill(sub, { '{pause_duration}': hl(seconds_to_time(paused.paused_counter, false)) }) + '</p>';
        } else {
            content =
                '<div class="pause-glyph rv-pop"' + delay(0.1) + '><i></i><i></i></div>' +
                '<h2 class="display rv-mask"' + delay(0.4) + '>' + ReplaceStandardStrings(functions.get_user_movie_stats_pause_title_none) + '</h2>' +
                '<p class="lede rv"' + delay(0.75) + '>' + ReplaceStandardStrings(functions.get_user_movie_stats_pause_subtitle_none) + '</p>';
        }
        return { duration: 7000, html: section('candy', 'center', bg(), content) };
    }

    function oldestMovieSlide(oldest) {
        var sub;
        if (oldest.year < 1950) { sub = functions.get_user_movie_stats_oldest_subtitle_pre_1950; }
        else if (oldest.year < 1975) { sub = functions.get_user_movie_stats_oldest_subtitle_pre_1975; }
        else if (oldest.year < 2000) { sub = functions.get_user_movie_stats_oldest_subtitle_pre_2000; }
        else { sub = functions.get_user_movie_stats_oldest_subtitle; }

        var content =
            (hasPoster(oldest) ? '<div class="rv-pop"' + delay(0.1, 'display:flex;justify-content:center') + '>' + poster(oldest, 'small-poster vintage') + '</div>' : '') +
            '<div class="mega lg rv"' + delay(0.3) + '>' + countUp(oldest.year, { from: currentYear(), plain: true }) + '</div>' +
            '<h2 class="display sm rv"' + delay(0.6) + '>' + fill(functions.get_user_movie_stats_oldest_title, { '{movie_title}': hl(oldest.title) + ' (' + esc(oldest.year) + ')' }) + '</h2>' +
            '<p class="fine rv"' + delay(0.9) + '>' + ReplaceStandardStrings(sub) + '</p>';
        return { duration: 7500, html: section('gold', 'center', bg(), content) };
    }

    function birthDecadeSlide(data, mediaType, theme) {
        var prefix = 'get_user_' + mediaType + '_stats_birth_decade_';
        var s = function (k) { return functions[prefix + k] || ''; };
        var content, share = null;

        if (data && !data.error) {
            var title, sub, age = hl(data.estimated_age);
            if (data.estimated_birth_year >= 2010) {
                title = fill(s('title_recent'), { '{age}': age, '{peak_year}': esc(data.nostalgia_peak_year) });
                sub = fill(s('subtitle_recent'), { '{peak_year}': hl(data.nostalgia_peak_year) });
            } else if (data.estimated_birth_year < 1920) {
                title = fill(s('title_ancient'), { '{age}': age });
                sub = fill(s('subtitle_ancient'), { '{peak_year}': hl(data.nostalgia_peak_year) });
            } else {
                title = fill(s('title'), { '{age}': age });
                sub = fill(s('subtitle'), { '{birth_decade}': hl(data.estimated_birth_decade) });
            }

            content =
                '<div class="kicker rv"' + delay(0.1) + '>' + esc(s('chart_title')) + '</div>' +
                '<div class="mega rv-pop"' + delay(0.25) + '>' + countUp(data.estimated_age, { plain: true }) + '</div>' +
                '<h2 class="display sm rv"' + delay(0.55) + '>' + title + '</h2>' +
                '<p class="lede rv"' + delay(0.8) + '>' + sub + '</p>' + histogram(data, s('chart_legend'));

            var shareTitle = title, shareSub = sub;
            share = function () {
                var spec = cardBase('age');
                spec.kicker = mediaType === 'movie' ? 'My movie age' : 'My TV age';
                spec.age = data.estimated_age;
                spec.line1 = plainText(shareTitle);
                spec.line2 = plainText(shareSub);
                var h = histogramData(data);
                spec.bars = h.bars;
                spec.axis = h.bars.length ? [String(h.min), s('chart_legend') + ' ' + data.nostalgia_peak_year, String(h.max)] : [];
                return spec;
            };
        } else {
            content =
                '<h2 class="display rv-mask"' + delay(0.1) + '>' + ReplaceStandardStrings(s('title_error')) + '</h2>' +
                '<p class="lede rv"' + delay(0.5) + '>' + ReplaceStandardStrings(s('subtitle_error')) + '</p>';
        }
        return { duration: 9000, share: share, html: section(theme, '', bg(), content) };
    }

    // Year-by-year bar heights (0..1, log scale) shared by the slide and its card.
    function histogramData(data) {
        var dist = data.raw_year_distribution || {};
        var years = Object.keys(dist).map(Number).sort(function (a, b) { return a - b; });
        if (!years.length) { return { bars: [] }; }
        var min = years[0], max = years[years.length - 1];
        var peak = Math.max.apply(Math, years.map(function (y) { return dist[y]; }));
        var bars = [];
        for (var y = min; y <= max; y++) {
            var v = dist[y] || 0;
            bars.push({ year: y, value: v, height: v ? Math.log(v + 1) / Math.log(peak + 1) : 0.02, zero: !v, peak: !!v && y === data.nostalgia_peak_year });
        }
        return { min: min, max: max, bars: bars };
    }

    function histogram(data, legend) {
        var h = histogramData(data);
        if (!h.bars.length) { return ''; }
        var min = h.min, max = h.max;
        var bars = '';
        h.bars.forEach(function (b) {
            var cls = b.zero ? 'zero' : (b.peak ? 'peak' : '');
            bars += '<i class="' + cls + '" title="' + b.year + (b.value ? ': ' + b.value.toFixed(1) + '%' : '') + '" style="height:' + (b.height * 100).toFixed(1) + '%;--d:' + (1 + (b.year - min) / Math.max(1, max - min) * 0.9).toFixed(2) + 's"></i>';
        });
        return '<div class="rv"' + delay(0.95) + '><div class="histo">' + bars + '</div>' +
            '<div class="histo-axis"><span>' + min + '</span><span style="color:var(--accent)">● ' + esc(legend) + ' ' + esc(data.nostalgia_peak_year) + '</span><span>' + max + '</span></div></div>';
    }

    function buddySlide(buddy, topShow) {
        var me = userName();
        var content;
        var showTitle = hl(topShow.grandparent_title);
        if (buddy.buddy_found) {
            var combined = seconds_to_time(parseInt(topShow.duration, 10) + parseInt(buddy.buddy_duration, 10));
            content =
                '<div class="buddies"><div class="avatar" style="--h:' + hue(me) + '">' + esc(initials(me)) + '</div>' +
                '<div class="heart rv-pop"' + delay(1) + '>💞</div>' +
                '<div class="avatar" style="--h:' + hue(buddy.buddy_name) + '">' + esc(initials(buddy.buddy_name)) + '</div></div>' +
                '<h2 class="display sm rv"' + delay(0.6) + '>' + fill(functions.get_user_show_stats_buddy_title, { '{top_show_title}': showTitle, '{buddy_username}': hl(buddy.buddy_name) }) + '</h2>' +
                '<p class="lede rv"' + delay(0.9) + '>' + fill(functions.get_user_show_stats_buddy_subtitle, { '{buddy_duration_sum}': hl(combined), '{top_show_title}': esc(topShow.grandparent_title) }) + '</p>';
        } else {
            content =
                '<div class="buddies"><div class="avatar rv-pop" style="--h:' + hue(me) + '">' + esc(initials(me)) + '</div></div>' +
                '<h2 class="display sm rv"' + delay(0.5) + '>' + fill(functions.get_user_show_stats_buddy_title_none, { '{top_show_title}': showTitle }) + '</h2>' +
                '<p class="lede rv"' + delay(0.8) + '>' + ReplaceStandardStrings(functions.get_user_show_stats_buddy_subtitle_none) + '</p>';
        }
        return { duration: 8500, html: section('candy', 'center', bg(), content) };
    }

    function episodeSlide(ep) {
        var content =
            (hasPoster(ep) ? '<div class="rv-drop"' + delay(0.1, 'display:flex;justify-content:center') + '>' + poster(ep, 'small-poster') + '</div>' : '') +
            '<div class="kicker rv"' + delay(0.35) + '>On repeat</div>' +
            '<h2 class="display sm rv"' + delay(0.5) + '>' + fill(functions.get_user_show_stats_most_played_title, { '{show_episode}': hl(ep.title), '{show_title}': esc(ep.grandparent_title) }) + '</h2>' +
            '<p class="lede rv"' + delay(0.8) + '>' + fill(functions.get_user_show_stats_most_played_subtitle, { '{episode_play_sum}': hl(play_plays(ep.plays)), '{episode_duration_sum}': hl(seconds_to_time(ep.duration, false)) }) + '</p>';
        return { duration: 7500, html: section('sunset', 'center', bg(), content) };
    }

    function oldestAlbumSlide(album) {
        var content =
            '<div class="rv-pop"' + delay(0.1, 'width:66%') + '><div class="vinyl" style="width:100%"><div class="label" style="background:var(--accent)">' + esc(album.year) + '</div></div></div>' +
            '<h2 class="display sm rv"' + delay(0.5) + '>' + fill(functions.get_user_music_stats_oldest_album_title, { '{album_title}': hl(album.parent_title) + ' (' + esc(album.year) + ')', '{album_artist}': esc(album.grandparent_title) }) + '</h2>' +
            '<p class="fine rv"' + delay(0.8) + '>' + ReplaceStandardStrings(functions.get_user_music_stats_oldest_album_subtitle) + '</p>';
        return { duration: 7000, html: section('gold', 'center', bg(), content) };
    }

    // ------------------------------------------------------------------
    // Sections
    // ------------------------------------------------------------------

    function movieSlides() {
        var d = results.user.user_movies.data;
        if (!(d.movie_plays >= 1)) {
            return [noneSlide('ocean', functions.get_user_movie_stats_title, functions.get_user_movie_stats_subtitle_none, functions.get_user_movie_stats_subsubtitle_none, 'film')];
        }
        var single = d.movie_plays === 1;
        var choice = listChoice(d.movies_duration, d.movies_plays);
        var top = choice.items[0];
        var audio = audioFor(top, 'movie');
        var out = [];

        out.push(openerSlide({
            theme: 'ocean', glyph: 'film', audio: audio, wall: choice.items,
            kicker: functions.get_user_movie_stats_title, count: d.movie_plays,
            subtitle: fill(single ? functions.get_user_movie_stats_subtitle_one : functions.get_user_movie_stats_subtitle, { '{movie_count}': hl(number_with_spaces(d.movie_plays)) }),
            subsub: ReplaceStandardStrings(single ? functions.get_user_movie_stats_subsubtitle_one : functions.get_user_movie_stats_subsubtitle),
            spent: fill(functions.get_user_movie_stats_spent_title, { '{movie_sum_duration}': hl(seconds_to_time(d.movie_duration, false)) })
        }));
        if (top) {
            out.push(heroSlide({ theme: 'ocean', kind: 'movie', entry: top, audio: audio, kicker: single ? functions.get_user_movie_stats_top_movie : '#1 · ' + functions.get_user_movie_stats_top_movie_plural }));
        }
        if (choice.items.length > 1) {
            out.push(listSlide({ theme: 'midnight', kind: 'movie', choice: choice, audio: audio, title: functions.get_user_movie_stats_top_movie_plural }));
        }
        out.push(completionSlide(d.user_movie_finishing_percent || 0, single));
        if (d.user_movie_most_paused) { out.push(pausedSlide(d.user_movie_most_paused, single)); }
        if (!single && d.user_movie_oldest && !d.user_movie_oldest.error && d.user_movie_oldest.year) { out.push(oldestMovieSlide(d.user_movie_oldest)); }
        if (functions.get_user_movie_stats_birth_decade && d.user_movie_birth_decade) { out.push(birthDecadeSlide(d.user_movie_birth_decade, 'movie', 'violet')); }
        return out;
    }

    function showSlides() {
        var d = results.user.user_shows.data;
        if (!(d.show_plays >= 1)) {
            return [noneSlide('lime', functions.get_user_show_stats_title, functions.get_user_show_stats_subtitle_none, functions.get_user_show_stats_subsubtitle_none, 'tv')];
        }
        var single = d.show_plays === 1;
        var choice = listChoice(d.shows_duration, d.shows_plays);
        var top = choice.items[0];
        var audio = audioFor(top, 'show');
        var out = [];

        out.push(openerSlide({
            theme: 'lime', glyph: 'tv', audio: audio, wall: choice.items,
            kicker: functions.get_user_show_stats_title, count: d.show_plays,
            subtitle: fill(single ? functions.get_user_show_stats_subtitle_one : functions.get_user_show_stats_subtitle, { '{show_count}': hl(number_with_spaces(d.show_plays)) }),
            subsub: ReplaceStandardStrings(single ? functions.get_user_show_stats_subsubtitle_one : functions.get_user_show_stats_subsubtitle),
            spent: fill(functions.get_user_show_stats_spent_title, { '{show_sum_duration}': hl(seconds_to_time(d.show_duration, false)) })
        }));
        if (top) {
            out.push(heroSlide({ theme: 'lime', kind: 'show', entry: top, audio: audio, kicker: single ? functions.get_user_show_stats_top_show : '#1 · ' + functions.get_user_show_stats_top_show_plural }));
        }
        if (choice.items.length > 1) {
            out.push(listSlide({ theme: 'mint', kind: 'show', choice: choice, audio: audio, title: functions.get_user_show_stats_top_show_plural }));
        }
        if (d.shows_duration && d.shows_duration.length > 0 && d.show_buddy && !d.show_buddy.error && functions.get_user_show_stats_buddy) {
            out.push(buddySlide(d.show_buddy, d.shows_duration[0]));
        }
        var ep = d.episode_duration_longest;
        if (ep && ep.plays && ep.duration) { out.push(episodeSlide(ep)); }
        if (functions.get_user_show_stats_birth_decade && d.user_show_birth_decade) { out.push(birthDecadeSlide(d.user_show_birth_decade, 'show', 'ocean')); }
        return out;
    }

    function musicSlides() {
        var d = results.user.user_music.data;
        if (!(d.track_plays >= 1)) {
            return [noneSlide('sunset', functions.get_user_music_stats_title, functions.get_user_music_stats_subtitle_none, functions.get_user_music_stats_subsubtitle_none, 'note')];
        }
        var single = d.track_plays === 1;
        var tracks = listChoice(d.tracks_duration, d.tracks_plays);
        var artists = listChoice(d.artists_duration, d.artists_plays);
        var albums = listChoice(d.albums_duration, d.albums_plays);
        var trackAudio = audioFor(tracks.items[0], 'track');
        var out = [];

        var spent = fill(functions.get_user_music_stats_spent_title, { '{music_sum_duration}': hl(seconds_to_time(d.track_duration, false)) });
        if (d.track_duration > 3600) {
            spent += ' ' + fill(functions.get_user_music_stats_spent_subtitle, { '{music_sum_minutes}': hl(number_with_spaces(Math.floor(d.track_duration / 60))) });
        }

        out.push(openerSlide({
            theme: 'sunset', glyph: 'note', audio: trackAudio,
            kicker: functions.get_user_music_stats_title, count: d.track_plays,
            subtitle: fill(single ? functions.get_user_music_stats_subtitle_one : functions.get_user_music_stats_subtitle, { '{track_count}': hl(number_with_spaces(d.track_plays)) }),
            subsub: ReplaceStandardStrings(single ? functions.get_user_music_stats_subsubtitle_one : functions.get_user_music_stats_subsubtitle),
            spent: spent,
            art: '<div class="vinyl bg-vinyl"><div class="label" style="background:var(--accent)">♪</div></div>'
        }));

        if (artists.items[0]) {
            out.push(heroSlide({ theme: 'candy', kind: 'artist', entry: artists.items[0], audio: audioFor(artists.items[0], 'artist'), kicker: '#1 · ' + functions.get_user_music_stats_top_artist_plural }));
        }
        if (tracks.items.length > 0) {
            out.push(listSlide({ theme: 'sunset', kind: 'track', choice: tracks, audio: trackAudio, title: single ? functions.get_user_music_stats_top_track : functions.get_user_music_stats_top_track_plural }));
        }
        if (artists.items.length > 1) {
            out.push(listSlide({ theme: 'candy', kind: 'artist', choice: artists, audio: audioFor(artists.items[0], 'artist'), title: functions.get_user_music_stats_top_artist_plural }));
        }
        if (albums.items.length > 1) {
            out.push(listSlide({ theme: 'violet', kind: 'album', choice: albums, audio: audioFor(albums.items[0], 'album'), title: functions.get_user_music_stats_top_album_plural }));
        }
        if (d.user_album_oldest && !d.user_album_oldest.error && d.user_album_oldest.year) { out.push(oldestAlbumSlide(d.user_album_oldest)); }
        return out;
    }

    function serverSlides() {
        var ys = results.year_stats;
        var out = [];
        var showMovies = functions.get_year_stats_movies && ok(ys.year_movies) && ys.year_movies.data.movie_plays > 0;
        var showShows = functions.get_year_stats_shows && ok(ys.year_shows) && ys.year_shows.data.show_plays > 0;
        var showMusic = functions.get_year_stats_music && ok(ys.year_music) && ys.year_music.data.music_plays > 0;

        var movieChoice = showMovies ? listChoice(ys.year_movies.data.movies_duration, ys.year_movies.data.movies_plays) : null;
        var showChoice = showShows ? listChoice(ys.year_shows.data.shows_duration, ys.year_shows.data.shows_plays) : null;
        var musicChoice = showMusic ? listChoice(ys.year_music.data.artists_duration, ys.year_music.data.artists_plays) : null;
        var serverAudio = (showChoice && audioFor(showChoice.items[0], 'show')) || (movieChoice && audioFor(movieChoice.items[0], 'movie')) || null;

        // Opener with totals
        var tiles = '', lines = '', count = 0, sum = 0;
        if (showMovies) {
            count++; sum += ys.year_movies.data.movie_duration;
            tiles += '<div class="stat-tile"><div class="n">' + countUp(Math.round(ys.year_movies.data.movie_duration / 3600)) + 'h</div><div class="l">' + esc(functions.get_user_movie_stats_title.replace(/!$/, '')) + '</div></div>';
            lines += '<p class="fine">' + fill(functions.get_year_stats_movies_duration_title, { '{movie_duration_sum}': hl(seconds_to_time(ys.year_movies.data.movie_duration, false)) }) + '</p>';
        }
        if (showShows) {
            count++; sum += ys.year_shows.data.show_duration;
            tiles += '<div class="stat-tile"><div class="n">' + countUp(Math.round(ys.year_shows.data.show_duration / 3600)) + 'h</div><div class="l">' + esc(functions.get_user_show_stats_title.replace(/!$/, '')) + '</div></div>';
            lines += '<p class="fine">' + fill(functions.get_year_stats_shows_duration_title, { '{show_duration_sum}': hl(seconds_to_time(ys.year_shows.data.show_duration, false)) }) + '</p>';
        }
        if (showMusic) {
            count++; sum += ys.year_music.data.music_duration;
            tiles += '<div class="stat-tile"><div class="n">' + countUp(Math.round(ys.year_music.data.music_duration / 3600)) + 'h</div><div class="l">' + esc(functions.get_user_music_stats_title.replace(/!$/, '')) + '</div></div>';
            lines += '<p class="fine">' + fill(functions.get_year_stats_music_duration_title, { '{music_duration_sum}': hl(seconds_to_time(ys.year_music.data.music_duration, false)) }) + '</p>';
        }
        if (count > 1) {
            lines = '<p class="lede">' + fill(functions.get_year_stats_duration_sum_title, { '{all_duration_sum}': hl(seconds_to_time(Math.floor(sum), false)) }) + '</p>';
        }

        out.push({
            duration: 9000, audio: serverAudio,
            html: section('midnight', '', bg(glyph('globe')),
                '<div class="kicker rv"' + delay(0.1) + '>' + esc(application_name) + '</div>' +
                '<h2 class="display rv-mask"' + delay(0.2) + '>' + ReplaceStandardStrings(functions.get_year_stats_title) + '</h2>' +
                '<p class="lede rv"' + delay(0.5) + '>' + ReplaceStandardStrings(functions.get_year_stats_subtitle) + '</p>' +
                '<p class="fine rv"' + delay(0.7) + '>' + ReplaceStandardStrings(functions.get_year_stats_subsubtitle) + '</p>' +
                (tiles ? '<div class="stat-tiles rv"' + delay(0.9) + '>' + tiles + '</div>' : '') +
                '<div class="rv"' + delay(1.2, 'display:flex;flex-direction:column;gap:.4em') + '>' + lines + '</div>')
        });

        if (functions.get_year_stats_leaderboard && ok(ys.year_users)) {
            var users = listChoice(ys.year_users.data.users_duration, ys.year_users.data.users_plays);
            if (users.items.length) { out.push(leaderboardSlide(users, serverAudio)); }
        }
        if (movieChoice) { out.push(listSlide({ theme: 'ocean', kind: 'movie', choice: movieChoice, audio: audioFor(movieChoice.items[0], 'movie'), kicker: 'Server-wide', title: functions.get_year_stats_movies_title })); }
        if (showChoice) { out.push(listSlide({ theme: 'lime', kind: 'show', choice: showChoice, audio: audioFor(showChoice.items[0], 'show'), kicker: 'Server-wide', title: functions.get_year_stats_shows_title })); }
        if (musicChoice) { out.push(listSlide({ theme: 'sunset', kind: 'artist', choice: musicChoice, audio: audioFor(musicChoice.items[0], 'artist'), kicker: 'Server-wide', title: functions.get_year_stats_music_title })); }
        return out;
    }

    function podium(items) {
        var order = [1, 0, 2]; // silver, gold, bronze
        var html = '<div class="podium">';
        order.forEach(function (i, n) {
            var u = items[i];
            if (!u) { html += '<div class="step"></div>'; return; }
            html += '<div class="step p' + (i + 1) + (isMe(u) ? ' me' : '') + '">' +
                '<div class="avatar rv-pop" style="--h:' + hue(u.user) + ';width:3.2em;height:3.2em;font-size:1em;--d:' + (1.2 + (2 - i) * 0.2) + 's">' + esc(initials(u.user)) + '</div>' +
                '<div class="who rv" style="--d:' + (1.3 + (2 - i) * 0.2) + 's">' + esc(u.user) + '</div>' +
                '<div class="block" style="--d:' + (0.3 + n * 0.15) + 's"><span>' + (i + 1) + '</span></div></div>';
        });
        return html + '</div>';
    }

    function leaderboardSlide(choice, audio) {
        var rest = choice.items.slice(3, 8);
        var content =
            '<div class="list-head rv"' + delay(0.05) + '><div><div class="kicker">Leaderboard</div><h2 class="display md">' +
            ReplaceStandardStrings(functions.get_year_stats_leaderboard_title) + '</h2></div>' + sortToggle(choice) + '</div>' +
            '<div data-podium>' + podium(choice.items) + '</div>' +
            '<ol class="top-list compact" data-rest>' + listItems(rest, 'user', 3) + '</ol>';
        return {
            duration: 10000, audio: audio, list: { choice: choice, kind: 'user', podium: true },
            html: section('gold', '', bg(), content)
        };
    }

    function summarySlide(defaultAudio) {
        var cols = [];
        var art = '';
        var big = [];
        var spec = cardBase('summary');
        spec.art = [];
        spec.columns = [];
        spec.stats = [];
        var addCol = function (title, items, kind) {
            if (!items || !items.length) { return; }
            cols.push('<div><h4>' + esc(title) + '</h4><ol>' + items.slice(0, 5).map(function (e) { return '<li>' + esc(entryTitle(e, kind)) + '</li>'; }).join('') + '</ol></div>');
            spec.columns.push({ heading: plainText(ReplaceStandardStrings(title)), items: items.slice(0, 5).map(function (e) { return entryTitle(e, kind); }) });
        };
        var addArt = function (entry, kind) {
            if (!entry) { return; }
            if (hasPoster(entry)) { art += poster(entry, ''); }
            spec.art.push({ title: entryTitle(entry, kind), url: posterUrl(entry) });
        };

        var movies = summaryData.movies, shows = summaryData.shows, artists = summaryData.artists;
        if (movies) { addCol(functions.get_user_movie_stats_top_movie_plural, movies.items, 'movie'); addArt(movies.items[0], 'movie'); }
        if (shows) { addCol(functions.get_user_show_stats_top_show_plural, shows.items, 'show'); addArt(shows.items[0], 'show'); }
        if (cols.length < 2 && artists) { addCol(functions.get_user_music_stats_top_artist_plural, artists.items, 'artist'); }
        if (!cols.length) { return null; }

        if (summaryData.totalSeconds > 0) {
            big.push('<div><h4>Minutes</h4><div class="summary-big">' + esc(number_with_spaces(minutesOf(summaryData.totalSeconds))) + '</div></div>');
            spec.minutes = number_with_spaces(minutesOf(summaryData.totalSeconds));
        }
        if (artists && artists.items[0] && cols.length >= 2) {
            big.push('<div><h4>Top artist</h4><div class="summary-big" style="font-size:1.15em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + esc(artists.items[0].grandparent_title) + '</div></div>');
            spec.stats.push({ label: 'Top artist', value: artists.items[0].grandparent_title });
        }
        if (summaryData.age) {
            if (!(artists && artists.items[0] && cols.length >= 2)) {
                big.push('<div><h4>Viewing age</h4><div class="summary-big">' + esc(summaryData.age) + '</div></div>');
            }
            spec.stats.push({ label: 'Viewing age', value: String(summaryData.age) });
        }

        var card =
            '<div class="summary rv-tilt"' + delay(0.1) + '>' +
            '<div class="summary-head">' + (art ? '<div class="summary-art">' + art + '</div>' : '') +
            '<div><div class="kicker" style="color:#fff;opacity:.75">' + esc(currentYear()) + ' Wrapped</div><div class="summary-title">' + esc(userName()) + '</div></div></div>' +
            '<div class="summary-cols">' + cols.join('') + '</div>' +
            (big.length ? '<div class="summary-cols">' + big.join('') + '</div>' : '') +
            '<div class="summary-foot"><span>' + esc(application_name) + '</span><span>' + esc(results.date || '') + '</span></div></div>' +
            '<div class="rv" data-interactive style="--d:1s;display:flex;justify-content:center"><button class="btn btn-primary share-cta" data-action="share">' + ICONS.share + ' Share as image</button></div>';

        return { id: 'summary', duration: 0, audio: defaultAudio, share: function () { return spec; }, html: section('violet', '', bg(), card) };
    }

    function outroSlide(defaultAudio) {
        var confetti = '';
        var colors = ['#f472b6', '#fde047', '#67e8f9', '#a3e635', '#c4b5fd'];
        for (var i = 0; i < 26; i++) {
            confetti += '<i style="left:' + (Math.random() * 100).toFixed(1) + '%;--c:' + colors[i % colors.length] + ';--d:' + (Math.random() * 5).toFixed(2) + 's"></i>';
        }

        var actions = '';
        if (!link_mode && functions.create_share_links) {
            actions +=
                '<button class="btn btn-primary" id="share_wrapped_button" onclick="create_wrapped_link()"><img src="assets/share.svg" class="btn_logo" alt=""><p2 id="share_wrapped_button_text">Share wrapped page</p2></button>' +
                '<div id="share_wrapped_results_title_div" style="display:none"><p class="share-title">Shareable link (valid for 7 days):</p></div>' +
                '<div class="share-row" id="share_wrapped_results_div">' +
                '<span id="share_wrapped_results_url" class="share_wrapped_url"></span>' +
                '<img id="share_wrapped_copy" src="assets/share.svg" title="Copy the URL" alt="Copy" onclick="copy_link_user();">' +
                (functions.plex_auth ? '<img id="share_wrapped_delete" src="assets/trash.svg" title="Delete this URL" alt="Delete" onclick="delete_new_link_user();">' : '') +
                '</div>';
        }
        actions +=
            '<button class="btn" data-action="replay"><img src="assets/restart.svg" class="btn_logo" alt="">Watch again</button>' +
            '<button class="btn btn-ghost" data-action="home"><img src="assets/close.svg" class="btn_logo" alt=""><p2 id="return_home_text">Return</p2></button>';

        var content =
            '<div class="kicker rv"' + delay(0.1) + '>' + esc(currentYear()) + ' · that\'s a wrap</div>' +
            '<h2 class="display xl rv-mask"' + delay(0.2) + '>' + ReplaceStandardStrings(functions.stats_outro_title) + '</h2>' +
            '<p class="lede rv"' + delay(0.55) + '>' + ReplaceStandardStrings(functions.stats_outro_subtitle) + '</p>' +
            '<div class="outro-actions rv" data-interactive' + delay(0.8) + '>' + actions + '</div>';

        return { id: 'outro', duration: 0, audio: defaultAudio, html: section('ember', 'center', bg('<div class="fireworks">' + confetti + '</div>'), content) };
    }

    // ------------------------------------------------------------------
    // Building the story
    // ------------------------------------------------------------------

    var summaryData = {};

    function buildSlides() {
        var slides = [];
        var u = results.user || {};
        var movieOn = functions.get_user_movie_stats && ok(u.user_movies);
        var showOn = functions.get_user_show_stats && ok(u.user_shows);
        var musicOn = functions.get_user_music_stats && ok(u.user_music);
        var ys = results.year_stats;
        var serverOn = ys && !ys.error && (functions.get_year_stats_movies || functions.get_year_stats_shows || functions.get_year_stats_music);

        summaryData = { totalSeconds: 0 };
        var parts = [];
        if (movieOn) {
            var md = u.user_movies.data;
            parts.push({ label: functions.get_user_movie_stats_title.replace(/!$/, ''), seconds: md.movie_duration || 0 });
            if (md.movie_plays > 0) { summaryData.movies = listChoice(md.movies_duration, md.movies_plays); }
            if (md.user_movie_birth_decade && !md.user_movie_birth_decade.error) { summaryData.age = md.user_movie_birth_decade.estimated_age; }
        }
        if (showOn) {
            var sd = u.user_shows.data;
            parts.push({ label: functions.get_user_show_stats_title.replace(/!$/, ''), seconds: sd.show_duration || 0 });
            if (sd.show_plays > 0) { summaryData.shows = listChoice(sd.shows_duration, sd.shows_plays); }
        }
        if (musicOn) {
            var mu = u.user_music.data;
            parts.push({ label: functions.get_user_music_stats_title.replace(/!$/, ''), seconds: mu.track_duration || 0 });
            if (mu.track_plays > 0) { summaryData.artists = listChoice(mu.artists_duration, mu.artists_plays); }
        }
        summaryData.totalSeconds = parts.reduce(function (s, p) { return s + p.seconds; }, 0);

        // The "signature" tune for the intro, summary and outro.
        var defaultAudio =
            (summaryData.shows && audioFor(summaryData.shows.items[0], 'show')) ||
            (summaryData.movies && audioFor(summaryData.movies.items[0], 'movie')) ||
            (musicOn && u.user_music.data.tracks_duration && audioFor(u.user_music.data.tracks_duration[0], 'track')) || null;

        slides.push(introSlide(defaultAudio));
        var total = totalSlide(parts);
        if (total) { total.audio = defaultAudio; slides.push(total); }
        if (movieOn) { slides = slides.concat(movieSlides()); }
        if (showOn) { slides = slides.concat(showSlides()); }
        if (musicOn) { slides = slides.concat(musicSlides()); }
        if (serverOn) { slides = slides.concat(serverSlides()); }
        var summary = summarySlide(defaultAudio);
        if (summary) { slides.push(summary); }
        slides.push(outroSlide(defaultAudio));
        return slides;
    }

    // ------------------------------------------------------------------
    // Audio: crossfading theme music, resolved through the Wrapperr API
    // ------------------------------------------------------------------

    var SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';

    var Music = {
        enabled: false,
        muted: false,
        paused: false,
        els: [],
        current: 0,
        key: null,
        token: 0,
        cache: {},
        volume: 0.6,

        init: function (stage) {
            this.enabled = !!functions.enable_theme_music;
            this.stage = stage;
            for (var i = 0; i < 2; i++) {
                var a = new Audio();
                a.loop = true;
                a.preload = 'auto';
                a.volume = 0;
                this.els.push(a);
            }
            try { this.muted = window.localStorage.getItem('wrapperr-muted') === '1'; } catch (e) { /* storage unavailable */ }
        },

        // Must run inside a user gesture so later play() calls are allowed (iOS).
        unlock: function () {
            this.els.forEach(function (a) {
                if (a.src) { return; }
                a.src = SILENCE;
                var p = a.play();
                if (p && p.then) { p.then(function () { a.pause(); }).catch(function () {}); }
            });
        },

        keyOf: function (spec) { return spec ? JSON.stringify(spec) : null; },

        resolve: function (spec) {
            var key = this.keyOf(spec);
            if (!this.enabled || !key) { return Promise.resolve(null); }
            if (!this.cache[key]) {
                var params = Object.keys(spec).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(spec[k]); }).join('&');
                this.cache[key] = fetch(api_url + 'get/theme?' + params, { credentials: 'same-origin' })
                    .then(function (r) { return r.ok ? r.json() : null; })
                    .then(function (j) { return j && j.data && j.data.found ? j.data : null; })
                    .catch(function () { return null; });
            }
            return this.cache[key];
        },

        play: function (spec) {
            if (!this.enabled) { return; }
            var key = this.keyOf(spec);
            if (key === this.key) { return; }
            this.key = key;
            var token = ++this.token;
            var self = this;
            if (!spec) { this.fadeOutCurrent(); NowPlaying.hide(); return; }

            this.resolve(spec).then(function (track) {
                if (token !== self.token) { return; }
                if (!track) { self.fadeOutCurrent(); NowPlaying.hide(); return; }
                self.crossfade(api_url + 'get/theme-audio/' + track.file);
                NowPlaying.show(track);
            });
        },

        crossfade: function (src) {
            var old = this.els[this.current];
            this.current = 1 - this.current;
            var next = this.els[this.current];
            next.src = src;
            next.currentTime = 0;
            next.volume = 0;
            next.muted = this.muted;
            if (!this.paused) {
                var p = next.play();
                if (p && p.catch) {
                    p.catch(function () { Story.toast('Tap the speaker to turn on sound'); });
                }
            }
            this.fade(next, this.volume, 1600);
            this.fade(old, 0, 900, function () { old.pause(); });
        },

        fadeOutCurrent: function () {
            var a = this.els[this.current];
            if (a) { this.fade(a, 0, 900, function () { a.pause(); }); }
        },

        fade: function (a, to, ms, done) {
            if (!a) { return; }
            if (a._fade) { cancelAnimationFrame(a._fade); }
            var from = a.volume, start = performance.now();
            var step = function (now) {
                var t = Math.min(1, (now - start) / ms);
                try { a.volume = from + (to - from) * t; } catch (e) { /* iOS: read-only volume */ }
                if (t < 1) { a._fade = requestAnimationFrame(step); } else { a._fade = null; if (done) { done(); } }
            };
            a._fade = requestAnimationFrame(step);
        },

        setMuted: function (muted) {
            this.muted = muted;
            this.els.forEach(function (a) { a.muted = muted; });
            try { window.localStorage.setItem('wrapperr-muted', muted ? '1' : '0'); } catch (e) { /* ignore */ }
            var a = this.els[this.current];
            if (!muted && !this.paused && a && a.src && a.src !== SILENCE && a.paused) { a.play().catch(function () {}); }
        },

        setPaused: function (paused) {
            this.paused = paused;
            var a = this.els[this.current];
            if (!a || !a.src || a.src === SILENCE) { return; }
            if (paused) { a.pause(); } else if (this.key) { a.play().catch(function () {}); }
        },

        stop: function () {
            this.key = null;
            this.token++;
            this.els.forEach(function (a) { a.pause(); });
        }
    };

    var NowPlaying = {
        el: null,
        show: function (track) {
            if (!this.el) { return; }
            this.el.querySelector('.np-text').innerHTML = '<b>' + esc(track.title) + '</b> <span>· ' + esc(track.artist || '') + '</span>';
            this.el.classList.add('show');
        },
        hide: function () { if (this.el) { this.el.classList.remove('show'); } }
    };

    // ------------------------------------------------------------------
    // Story engine
    // ------------------------------------------------------------------

    var ICONS = {
        sound: '<svg viewBox="0 0 24 24"><path d="M3 10v4h4l5 5V5L7 10H3zm13.5 2A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>',
        muted: '<svg viewBox="0 0 24 24"><path d="M16.5 12A4.5 4.5 0 0 0 14 8v2.2l2.4 2.4.1-.6zM19 12a7 7 0 0 1-.6 2.8l1.5 1.5A9 9 0 0 0 14 3.2v2.1A7 7 0 0 1 19 12zM4.3 3 3 4.3 7.7 9H3v6h4l5 5v-6.7l4.3 4.3a7 7 0 0 1-2.3 1.2v2.1a9 9 0 0 0 3.7-1.8l2 2 1.3-1.3L4.3 3zM12 4 9.9 6.1 12 8.2V4z"/></svg>',
        pause: '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>',
        play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
        close: '<svg viewBox="0 0 24 24"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z"/></svg>',
        share: '<svg viewBox="0 0 24 24"><path d="M16 5l-1.4 1.4L13 4.8V15h-2V4.8L9.4 6.4 8 5l4-4 4 4zM20 10v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2h3v2H6v11h12V10h-3V8h3a2 2 0 0 1 2 2z"/></svg>',
        prev: '<svg viewBox="0 0 24 24"><path d="M15.4 7.4 14 6l-6 6 6 6 1.4-1.4L10.8 12z"/></svg>',
        next: '<svg viewBox="0 0 24 24"><path d="M8.6 16.6 10 18l6-6-6-6-1.4 1.4 4.6 4.6z"/></svg>',
        clock: '<svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16zm.5-13H11v6l5.2 3.2.8-1.3-4.5-2.7z"/></svg>'
    };

    var Story = {
        slides: [],
        index: -1,
        started: false,
        paused: false,
        holding: false,
        elapsed: 0,
        last: 0,

        start: function () {
            var old = document.getElementById('story');
            if (old) { old.parentNode.removeChild(old); }

            this.slides = buildSlides();
            this.index = -1;
            this.started = false;
            this.paused = false;

            var root = document.createElement('div');
            root.id = 'story';
            root.className = 'story';
            root.setAttribute('role', 'region');
            root.setAttribute('aria-label', 'Your wrapped story');

            var segs = this.slides.map(function () { return '<div class="seg"><i></i></div>'; }).join('');
            root.innerHTML =
                '<div class="story-ambient"><div class="blob b1"></div><div class="blob b2"></div><div class="blob b3"></div></div>' +
                '<button class="story-arrow prev" data-action="prev" aria-label="Previous">' + ICONS.prev + '</button>' +
                '<div class="story-stage">' +
                '<div class="story-progress">' + segs + '</div>' +
                '<div class="story-top"><div class="story-brand">' + esc(application_name) + '<small>' + esc(currentYear()) + '</small></div>' +
                '<div class="story-controls">' +
                '<button class="icon-btn" data-action="mute" aria-label="Mute"' + (functions.enable_theme_music ? '' : ' hidden') + '></button>' +
                '<button class="icon-btn" data-action="share" aria-label="Share as image" hidden>' + ICONS.share + '</button>' +
                '<button class="icon-btn" data-action="pause" aria-label="Pause">' + ICONS.pause + '</button>' +
                '<button class="icon-btn" data-action="home" aria-label="Close">' + ICONS.close + '</button>' +
                '</div></div>' +
                '<div class="story-slides">' + this.slides.map(function (s) { return s.html; }).join('') + '</div>' +
                '<button class="now-playing" data-action="mute" aria-label="Toggle sound"><span class="eq"><i></i><i></i><i></i><i></i></span><span class="np-text"></span></button>' +
                '<div class="share-sheet" data-interactive hidden role="dialog" aria-label="Share your wrap as an image">' +
                '<div class="share-panel">' +
                '<div class="share-preview"><div class="spinner show"></div><img alt="Preview of your shareable wrap image"></div>' +
                '<div class="share-buttons">' +
                '<button class="btn btn-primary" data-action="share-native" hidden>' + ICONS.share + ' Share</button>' +
                '<button class="btn" data-action="share-save" disabled>Save image</button>' +
                '<button class="btn btn-ghost" data-action="share-copy" hidden>Copy image</button>' +
                '<button class="btn btn-ghost" data-action="share-close">Close</button>' +
                '</div>' +
                '<p class="hint">The image is made on your device. Nothing is uploaded.</p>' +
                '</div></div>' +
                '<div class="story-toast" role="status"></div>' +
                '</div>' +
                '<button class="story-arrow next" data-action="next" aria-label="Next">' + ICONS.next + '</button>';

            document.body.appendChild(root);
            document.body.classList.add('story-open');

            this.root = root;
            this.stage = root.querySelector('.story-stage');
            this.ambient = root.querySelector('.story-ambient');
            this.bars = root.querySelectorAll('.story-progress .seg i');
            this.sections = root.querySelectorAll('.story-slides > .slide');
            NowPlaying.el = root.querySelector('.now-playing');

            Music.init(this.stage);
            this.renderMute();
            this.bind();
            this.go(0);

            // Warm up the server-side music lookups for the first few slides.
            var self = this;
            setTimeout(function () { self.prefetch(0, 4); }, 300);
            requestAnimationFrame(function loop(now) { self.tick(now); self.raf = requestAnimationFrame(loop); });
        },

        bind: function () {
            var self = this;
            var stage = this.stage;
            var down = null, holdTimer = null;

            var interactive = function (target) {
                return target.closest('button, a, input, [data-interactive], .share-row');
            };

            stage.addEventListener('pointerdown', function (e) {
                if (interactive(e.target) || e.button > 0) { return; }
                down = { x: e.clientX, y: e.clientY, t: Date.now() };
                holdTimer = setTimeout(function () { self.holding = true; self.setHold(true); }, 230);
            });

            var finish = function (e) {
                clearTimeout(holdTimer);
                if (!down) { return; }
                var start = down;
                down = null;
                if (self.holding) { self.holding = false; self.setHold(false); return; }
                var dx = e.clientX - start.x, dy = e.clientY - start.y;
                if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) { if (dx < 0) { self.next(); } else { self.prev(); } return; }
                if (Math.abs(dy) > 30) { return; }
                var rect = stage.getBoundingClientRect();
                if (e.clientX - rect.left < rect.width * 0.3) { self.prev(); } else { self.next(); }
            };
            stage.addEventListener('pointerup', finish);
            stage.addEventListener('pointercancel', function () { clearTimeout(holdTimer); down = null; if (self.holding) { self.holding = false; self.setHold(false); } });
            stage.addEventListener('contextmenu', function (e) { if (!interactive(e.target)) { e.preventDefault(); } });

            this.root.addEventListener('click', function (e) {
                if (e.target.classList && e.target.classList.contains('share-sheet')) { self.closeShare(); return; }
                var actionEl = e.target.closest('[data-action]');
                if (actionEl) { self.action(actionEl.getAttribute('data-action')); return; }
                var sortEl = e.target.closest('[data-sort]');
                if (sortEl) { self.resort(sortEl); }
            });

            this.onKey = function (e) {
                if (e.target && /input|textarea/i.test(e.target.tagName)) { return; }
                if (self.sheetOpen) { if (e.key === 'Escape') { self.closeShare(); } return; }
                if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); self.next(); }
                else if (e.key === 'ArrowLeft') { e.preventDefault(); self.prev(); }
                else if (e.key === 'm' || e.key === 'M') { self.action('mute'); }
                else if (e.key === 'p' || e.key === 'P' || e.key === 'k') { self.action('pause'); }
            };
            document.addEventListener('keydown', this.onKey);

            document.addEventListener('visibilitychange', function () {
                if (document.hidden && !self.paused) { self.togglePause(true); }
            });
        },

        action: function (name) {
            switch (name) {
                case 'start': Music.unlock(); this.started = true; this.next(); break;
                case 'next': this.next(); break;
                case 'prev': this.prev(); break;
                case 'mute': Music.unlock(); Music.setMuted(!Music.muted); this.renderMute(); break;
                case 'pause': this.togglePause(); break;
                case 'replay': this.go(0); break;
                case 'home': Music.stop(); window.location.href = window.location.href.split('?')[0]; break;
                case 'share': this.openShare(); break;
                case 'share-native': this.shareNative(); break;
                case 'share-save': this.shareSave(); break;
                case 'share-copy': this.shareCopy(); break;
                case 'share-close': this.closeShare(); break;
            }
        },

        renderMute: function () {
            var btn = this.root.querySelector('.icon-btn[data-action=mute]');
            btn.innerHTML = Music.muted ? ICONS.muted : ICONS.sound;
            btn.setAttribute('aria-label', Music.muted ? 'Unmute' : 'Mute');
            this.stage.classList.toggle('is-muted', Music.muted);
        },

        togglePause: function (force) {
            this.paused = typeof force === 'boolean' ? force : !this.paused;
            var btn = this.root.querySelector('.icon-btn[data-action=pause]');
            btn.innerHTML = this.paused ? ICONS.play : ICONS.pause;
            btn.setAttribute('aria-label', this.paused ? 'Play' : 'Pause');
            this.stage.classList.toggle('is-paused', this.paused);
            Music.setPaused(this.paused);
        },

        setHold: function (on) {
            this.stage.classList.toggle('is-holding', on);
        },

        next: function () {
            if (this.sheetOpen) { return; }
            if (!this.started) { Music.unlock(); this.started = true; }
            if (this.index < this.slides.length - 1) { this.go(this.index + 1); }
        },

        prev: function () {
            if (this.sheetOpen) { return; }
            if (this.index > 0) { this.go(this.index - 1); } else { this.go(0); }
        },

        go: function (i) {
            var prevEl = this.sections[this.index];
            var slide = this.slides[i];
            var el = this.sections[i];
            if (!slide || !el) { return; }

            if (prevEl && prevEl !== el) {
                prevEl.classList.remove('is-active');
                prevEl.classList.add('is-leaving');
                setTimeout(function () { prevEl.classList.remove('is-leaving'); }, 700);
            } else if (prevEl === el) {
                // Replaying the same slide: restart its animations.
                el.classList.remove('is-active');
                void el.offsetWidth;
            }

            this.index = i;
            this.elapsed = 0;
            this.last = performance.now();
            if (this.paused) { this.togglePause(false); }

            el.classList.add('is-active');
            this.updateBars();
            this.syncAmbient(el);
            this.root.querySelector('.icon-btn[data-action=share]').hidden = !(slide.share && window.WrappedShare);
            this.runCounters(el);
            if (slide.tint && !slide.tinted) { this.tint(el, slide); }

            if (this.started) { Music.play(slide.audio); }
            this.prefetch(i + 1, 2);
        },

        tick: function (now) {
            var slide = this.slides[this.index];
            var dt = now - this.last;
            this.last = now;
            if (!slide || !this.started || this.paused || this.holding || !slide.duration) { return; }
            this.elapsed += dt;
            var bar = this.bars[this.index];
            if (bar) { bar.style.width = Math.min(100, this.elapsed / slide.duration * 100) + '%'; }
            if (this.elapsed >= slide.duration) { this.next(); }
        },

        updateBars: function () {
            var self = this;
            Array.prototype.forEach.call(this.bars, function (bar, n) {
                var slide = self.slides[n];
                if (n < self.index) { bar.style.width = '100%'; }
                else if (n > self.index) { bar.style.width = '0%'; }
                else { bar.style.width = slide.duration ? '0%' : '100%'; }
            });
        },

        syncAmbient: function (el) {
            var cs = getComputedStyle(el);
            var blobs = this.ambient.querySelectorAll('.blob');
            ['--c1', '--c2', '--c3'].forEach(function (v, n) {
                var c = cs.getPropertyValue(v).trim();
                if (c && blobs[n]) { blobs[n].style.background = c; }
            });
            this.root.style.background = cs.getPropertyValue('--bg').trim() || '';
        },

        runCounters: function (el) {
            var counters = el.querySelectorAll('[data-count]');
            Array.prototype.forEach.call(counters, function (c) {
                var target = parseFloat(c.getAttribute('data-count'));
                var from = c.hasAttribute('data-from') ? parseFloat(c.getAttribute('data-from')) : 0;
                var plain = c.hasAttribute('data-plain');
                var format = function (v) { v = Math.round(v); return plain ? String(v) : number_with_spaces(v); };
                if (c._raf) { cancelAnimationFrame(c._raf); }
                if (REDUCED_MOTION) { c.textContent = format(target); return; }
                var host = c.closest('[style*="--d"]');
                var wait = host ? parseFloat(getComputedStyle(host).getPropertyValue('--d')) * 1000 || 0 : 0;
                var dur = 1800, t0 = performance.now() + wait;
                c.textContent = format(from);
                var step = function (now) {
                    var t = Math.max(0, Math.min(1, (now - t0) / dur));
                    var eased = 1 - Math.pow(1 - t, 4);
                    c.textContent = format(from + (target - from) * eased);
                    if (t < 1) { c._raf = requestAnimationFrame(step); }
                };
                c._raf = requestAnimationFrame(step);
            });
        },

        // Tint a hero slide with the dominant colour of its poster.
        tint: function (el, slide) {
            var img = el.querySelector('.hero-poster');
            if (!img) { return; }
            var apply = function () {
                try {
                    var canvas = document.createElement('canvas');
                    canvas.width = 24; canvas.height = 36;
                    var ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, 24, 36);
                    var px = ctx.getImageData(0, 0, 24, 36).data;
                    var best = null, bestScore = -1, r = 0, g = 0, b = 0, n = 0;
                    for (var i = 0; i < px.length; i += 4) {
                        var max = Math.max(px[i], px[i + 1], px[i + 2]), min = Math.min(px[i], px[i + 1], px[i + 2]);
                        var sat = max ? (max - min) / max : 0;
                        var score = sat * (max / 255);
                        r += px[i]; g += px[i + 1]; b += px[i + 2]; n++;
                        if (score > bestScore && max > 60) { bestScore = score; best = [px[i], px[i + 1], px[i + 2]]; }
                    }
                    var c = bestScore > 0.25 && best ? best : [r / n, g / n, b / n];
                    var color = 'rgb(' + c.map(Math.round).join(',') + ')';
                    el.style.setProperty('--tint', color);
                    el.style.setProperty('--accent', 'color-mix(in srgb, ' + color + ' 55%, white)');
                    slide.tinted = true;
                } catch (e) { /* tainted canvas or decode error: keep theme colours */ }
            };
            if (img.complete && img.naturalWidth) { apply(); } else { img.addEventListener('load', apply, { once: true }); }
        },

        resort: function (button) {
            var el = this.sections[this.index];
            var slide = this.slides[this.index];
            if (!slide || !slide.list || !el.contains(button)) { return; }
            var mode = button.getAttribute('data-sort');
            var choice = slide.list.choice;
            choice.mode = mode;
            choice.items = choice.lists[mode] || [];
            Array.prototype.forEach.call(el.querySelectorAll('[data-sort]'), function (b) { b.classList.toggle('on', b === button); });
            if (slide.list.podium) {
                el.querySelector('[data-podium]').innerHTML = podium(choice.items);
                el.querySelector('[data-rest]').innerHTML = listItems(choice.items.slice(3, 8), 'user', 3);
            } else {
                el.querySelector('.top-list').innerHTML = listItems(choice.items, slide.list.kind);
            }
            this.elapsed = 0; // give the viewer time to read the new order
        },

        prefetch: function (from, count) {
            for (var i = from; i < Math.min(this.slides.length, from + count); i++) {
                if (this.slides[i].audio) { Music.resolve(this.slides[i].audio); }
            }
        },

        // Read the slide's colours as [r, g, b] for the share card.
        themeOf: function (el) {
            var probe = document.createElement('span');
            el.appendChild(probe);
            var out = {};
            ['bg', 'c1', 'c2', 'c3', 'accent', 'tint'].forEach(function (k) {
                probe.style.color = 'rgb(255, 255, 255)';
                probe.style.color = 'var(--' + k + ')';
                out[k] = parseColor(getComputedStyle(probe).color);
            });
            probe.parentNode.removeChild(probe);
            if (!el.style.getPropertyValue('--tint')) { delete out.tint; }
            return out;
        },

        openShare: function () {
            var slide = this.slides[this.index];
            var el = this.sections[this.index];
            if (!slide || !slide.share || !window.WrappedShare || this.sheetOpen) { return; }
            var self = this;
            var sheet = this.root.querySelector('.share-sheet');
            var img = sheet.querySelector('.share-preview img');
            var token = (this.shareToken || 0) + 1;
            this.shareToken = token;

            this.sheetOpen = true;
            this.sheetWasPaused = this.paused;
            if (!this.paused) { this.togglePause(true); }
            sheet.hidden = false;
            sheet.querySelector('.spinner').classList.add('show');
            img.removeAttribute('src');
            ['share-native', 'share-copy'].forEach(function (a) { sheet.querySelector('[data-action=' + a + ']').hidden = true; });
            sheet.querySelector('[data-action=share-save]').disabled = true;

            var spec = slide.share();
            WrappedShare.render(spec, this.themeOf(el)).then(function (blob) {
                if (token !== self.shareToken || !self.sheetOpen) { return; }
                var name = (spec.app + '-' + spec.year + '-wrapped').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '.png';
                self.shareBlob = blob;
                self.shareFile = new File([blob], name, { type: 'image/png' });
                self.shareText = 'My ' + spec.year + ' Wrapped';
                if (self.shareURL) { URL.revokeObjectURL(self.shareURL); }
                self.shareURL = URL.createObjectURL(blob);
                img.src = self.shareURL;
                sheet.querySelector('.spinner').classList.remove('show');
                sheet.querySelector('[data-action=share-save]').disabled = false;
                var canNative = navigator.canShare && navigator.share && navigator.canShare({ files: [self.shareFile] });
                sheet.querySelector('[data-action=share-native]').hidden = !canNative;
                sheet.querySelector('[data-action=share-copy]').hidden = !(window.ClipboardItem && navigator.clipboard && navigator.clipboard.write);
            }).catch(function () {
                self.closeShare();
                self.toast('Could not create the image');
            });
        },

        // Runs straight from the button press so the browser treats it as a
        // user gesture (required by the Web Share API).
        shareNative: function () {
            if (!this.shareFile) { return; }
            var self = this;
            navigator.share({ files: [this.shareFile], title: this.shareText, text: this.shareText }).catch(function (e) {
                if (!e || e.name !== 'AbortError') { self.toast('Sharing was not possible. Try Save image.'); }
            });
        },

        shareSave: function () {
            if (!this.shareURL) { return; }
            var a = document.createElement('a');
            a.href = this.shareURL;
            a.download = this.shareFile.name;
            document.body.appendChild(a);
            a.click();
            a.parentNode.removeChild(a);
            this.toast('Image saved');
        },

        shareCopy: function () {
            if (!this.shareBlob) { return; }
            var self = this;
            navigator.clipboard.write([new ClipboardItem({ 'image/png': this.shareBlob })])
                .then(function () { self.toast('Image copied'); })
                .catch(function () { self.toast('Copying is not allowed here. Try Save image.'); });
        },

        closeShare: function () {
            if (!this.sheetOpen) { return; }
            this.sheetOpen = false;
            this.shareToken = (this.shareToken || 0) + 1;
            this.root.querySelector('.share-sheet').hidden = true;
            if (!this.sheetWasPaused) { this.togglePause(false); }
        },

        toast: function (text) {
            var t = this.root && this.root.querySelector('.story-toast');
            if (!t) { return; }
            t.textContent = text;
            t.classList.add('show');
            clearTimeout(this._toast);
            this._toast = setTimeout(function () { t.classList.remove('show'); }, 2600);
        }
    };

    window.WrappedStory = {
        start: function () { Story.start(); },
        toast: function (text) { Story.toast(text); }
    };
})();

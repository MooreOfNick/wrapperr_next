/*
 * Shareable wrap images.
 *
 * Draws a 1080x1920 (story-sized) PNG of a wrapped slide entirely in the
 * browser, so users can post their wrap to social media without a share link
 * and without anyone needing to sign in. Nothing is uploaded anywhere.
 *
 *   WrappedShare.render(spec, theme) -> Promise<Blob>
 *
 * `spec` is plain data prepared by story.js ({ kind: 'summary' | 'hero' |
 * 'minutes' | 'age', ... }); `theme` holds the slide colours as [r, g, b].
 */
(function () {
    'use strict';

    var W = 1080, H = 1920, PAD = 84;
    var DISPLAY = '"Outfit", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif';
    var BODY = '"Inter", system-ui, -apple-system, "Segoe UI", sans-serif';

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    function font(weight, size, family) { return weight + ' ' + size + 'px ' + (family || DISPLAY); }

    function rgba(c, a) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }

    function loadImage(url) {
        return new Promise(function (resolve) {
            if (!url) { resolve(null); return; }
            var img = new Image();
            img.onload = function () { resolve(img); };
            img.onerror = function () { resolve(null); };
            img.src = url;
        });
    }

    function fontsReady() {
        if (!document.fonts || !document.fonts.load) { return Promise.resolve(); }
        var faces = ['900 100px Outfit', '800 100px Outfit', '700 100px Outfit', '700 40px Inter', '600 40px Inter', '500 40px Inter'];
        return Promise.all(faces.map(function (f) { return document.fonts.load(f).catch(function () {}); }));
    }

    function setSpacing(ctx, px) {
        if ('letterSpacing' in ctx) { ctx.letterSpacing = px + 'px'; }
    }

    function roundRect(ctx, x, y, w, h, r) {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    }

    function ellipsize(ctx, text, maxW) {
        text = String(text || '');
        if (ctx.measureText(text).width <= maxW) { return text; }
        while (text.length > 1 && ctx.measureText(text + '…').width > maxW) { text = text.slice(0, -1); }
        return text.trim() + '…';
    }

    // Break text into at most maxLines lines; the last one is ellipsized.
    function lines(ctx, text, maxW, maxLines) {
        var words = String(text || '').split(/\s+/).filter(Boolean);
        var out = [], line = '';
        for (var i = 0; i < words.length; i++) {
            var test = line ? line + ' ' + words[i] : words[i];
            if (ctx.measureText(test).width <= maxW || !line) {
                line = test;
            } else {
                out.push(line);
                line = words[i];
                if (out.length === maxLines - 1) {
                    line = words.slice(i).join(' ');
                    break;
                }
            }
        }
        if (line) { out.push(line); }
        if (out.length) { out[out.length - 1] = ellipsize(ctx, out[out.length - 1], maxW); }
        return out.slice(0, maxLines);
    }

    // Largest font size (down to min) at which text fits on one line.
    function fitSize(ctx, text, weight, max, min, maxW) {
        for (var size = max; size > min; size -= 4) {
            ctx.font = font(weight, size);
            if (ctx.measureText(text).width <= maxW) { return size; }
        }
        return min;
    }

    function shortTitle(text) { return String(text || '').replace(/^(the|a|an)\s+/i, ''); }

    function initials(text) {
        return shortTitle(text).split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w.charAt(0); }).join('').toUpperCase() || '?';
    }

    function hue(text) {
        var h = 0;
        text = String(text || '');
        for (var i = 0; i < text.length; i++) { h = (h * 31 + text.charCodeAt(i)) % 360; }
        return h;
    }

    // ------------------------------------------------------------------
    // Shared pieces
    // ------------------------------------------------------------------

    function background(ctx, theme, year) {
        ctx.fillStyle = rgba(theme.bg, 1);
        ctx.fillRect(0, 0, W, H);

        var blob = function (c, x, y, r, a) {
            var g = ctx.createRadialGradient(x, y, 0, x, y, r);
            g.addColorStop(0, rgba(c, a));
            g.addColorStop(1, rgba(c, 0));
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, W, H);
        };
        blob(theme.c1, 120, 260, 950, 0.85);
        blob(theme.c2, 1020, 1720, 1050, 0.8);
        blob(theme.c3, 640, 980, 620, 0.45);

        // Outlined year pattern, as on the intro slide.
        ctx.save();
        ctx.translate(W / 2, H / 2);
        ctx.rotate(-12 * Math.PI / 180);
        ctx.font = font(900, 300);
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(255,255,255,0.07)';
        var row = (year + '   ').repeat(8);
        for (var r = -5; r <= 5; r++) { ctx.strokeText(row, -2200 + (r % 2) * 420, r * 300); }
        ctx.restore();

        var shade = ctx.createLinearGradient(0, 0, 0, H);
        shade.addColorStop(0, 'rgba(0,0,0,0.25)');
        shade.addColorStop(0.45, 'rgba(0,0,0,0.05)');
        shade.addColorStop(1, 'rgba(0,0,0,0.45)');
        ctx.fillStyle = shade;
        ctx.fillRect(0, 0, W, H);
    }

    function kicker(ctx, text, x, y, theme, align) {
        ctx.save();
        ctx.font = font(700, 32);
        setSpacing(ctx, 7);
        ctx.fillStyle = rgba(theme.accent, 1);
        ctx.textAlign = align || 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(String(text).toUpperCase(), x, y);
        ctx.restore();
    }

    function footer(ctx, spec) {
        ctx.save();
        ctx.fillStyle = 'rgba(255,255,255,0.22)';
        ctx.fillRect(PAD, H - 150, W - PAD * 2, 2);
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#fff';
        ctx.font = font(800, 40);
        ctx.textAlign = 'left';
        ctx.fillText(ellipsize(ctx, spec.app, 520), PAD, H - 80);
        ctx.font = font(500, 30, BODY);
        ctx.fillStyle = 'rgba(255,255,255,0.72)';
        ctx.textAlign = 'right';
        ctx.fillText(spec.year + ' Wrapped', W - PAD, H - 82);
        ctx.restore();
    }

    function gradientText(ctx, text, x, y, size, theme, align) {
        ctx.save();
        ctx.font = font(900, size);
        ctx.textAlign = align || 'left';
        ctx.textBaseline = 'alphabetic';
        var g = ctx.createLinearGradient(0, y - size * 0.8, 0, y);
        g.addColorStop(0.2, '#ffffff');
        g.addColorStop(1, rgba(theme.accent, 1));
        ctx.fillStyle = g;
        setSpacing(ctx, -size * 0.03);
        ctx.fillText(text, x, y);
        ctx.restore();
    }

    // A poster (or a coloured placeholder) with rounded corners and a shadow.
    function poster(ctx, img, title, x, y, w, h, angle, glow) {
        ctx.save();
        ctx.translate(x + w / 2, y + h / 2);
        ctx.rotate((angle || 0) * Math.PI / 180);
        var r = w * 0.06;

        ctx.save();
        ctx.shadowColor = glow ? rgba(glow, 0.8) : 'rgba(0,0,0,0.55)';
        ctx.shadowBlur = glow ? 140 : 60;
        ctx.shadowOffsetY = glow ? 0 : 30;
        roundRect(ctx, -w / 2, -h / 2, w, h, r);
        ctx.fillStyle = '#111';
        ctx.fill();
        ctx.restore();

        roundRect(ctx, -w / 2, -h / 2, w, h, r);
        ctx.clip();
        if (img) {
            var scale = Math.max(w / img.width, h / img.height);
            var iw = img.width * scale, ih = img.height * scale;
            ctx.drawImage(img, -iw / 2, -ih / 2, iw, ih);
        } else {
            var hh = hue(title);
            var g = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
            g.addColorStop(0, 'hsl(' + hh + ',75%,58%)');
            g.addColorStop(1, 'hsl(' + (hh + 60) + ',75%,30%)');
            ctx.fillStyle = g;
            ctx.fillRect(-w / 2, -h / 2, w, h);
            ctx.fillStyle = '#fff';
            ctx.font = font(900, Math.round(w * 0.13));
            ctx.textBaseline = 'alphabetic';
            var ls = lines(ctx, title, w * 0.84, 4);
            ls.forEach(function (l, i) { ctx.fillText(l, -w / 2 + w * 0.08, h / 2 - w * 0.1 - (ls.length - 1 - i) * w * 0.14); });
        }
        ctx.restore();
    }

    function pill(ctx, text, x, y, theme) {
        ctx.save();
        ctx.font = font(600, 36, BODY);
        var w = ctx.measureText(text).width + 64;
        roundRect(ctx, x, y, w, 76, 38);
        ctx.fillStyle = 'rgba(255,255,255,0.14)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.2)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, x + 32, y + 40);
        ctx.restore();
        return w;
    }

    // ------------------------------------------------------------------
    // Cards
    // ------------------------------------------------------------------

    function summaryCard(ctx, spec, theme, imgs) {
        kicker(ctx, spec.app + ' · ' + spec.year + ' Wrapped', PAD, 170, theme);

        ctx.fillStyle = '#fff';
        ctx.textBaseline = 'alphabetic';
        var size = fitSize(ctx, spec.user, 900, 150, 84, W - PAD * 2);
        ctx.font = font(900, size);
        setSpacing(ctx, -size * 0.03);
        ctx.fillText(ellipsize(ctx, spec.user, W - PAD * 2), PAD, 170 + size * 1.05);
        setSpacing(ctx, 0);

        // Posters of the #1 movie and #1 show
        var art = spec.art || [];
        if (art.length === 1) {
            poster(ctx, imgs[0], art[0].title, W / 2 - 145, 430, 290, 435, -4);
        } else if (art.length >= 2) {
            poster(ctx, imgs[0], art[0].title, W / 2 - 290, 430, 290, 435, -7);
            poster(ctx, imgs[1], art[1].title, W / 2 + 10, 450, 290, 435, 6);
        }
        var top = art.length ? 960 : 500;

        if (spec.minutes) {
            kicker(ctx, 'Minutes watched & listened', PAD, top, theme);
            gradientText(ctx, spec.minutes, PAD, top + 160, 170, theme);
            top += 225;
        }

        // Two top-5 columns
        var colW = (W - PAD * 2 - 60) / 2;
        (spec.columns || []).slice(0, 2).forEach(function (col, c) {
            var x = PAD + c * (colW + 60);
            ctx.save();
            ctx.font = font(700, 28);
            setSpacing(ctx, 5);
            ctx.fillStyle = 'rgba(255,255,255,0.7)';
            ctx.fillText(ellipsize(ctx, col.heading.toUpperCase(), colW), x, top + 40);
            ctx.restore();
            col.items.slice(0, 5).forEach(function (item, i) {
                var y = top + 104 + i * 60;
                ctx.font = font(700, 36);
                ctx.fillStyle = rgba(theme.accent, 1);
                ctx.fillText(String(i + 1), x, y);
                ctx.font = font(700, 40, BODY);
                ctx.fillStyle = '#fff';
                ctx.fillText(ellipsize(ctx, item, colW - 52), x + 52, y);
            });
        });
        top += 104 + 4 * 60 + 70;

        // Extra stats
        (spec.stats || []).slice(0, 2).forEach(function (s, i) {
            var x = PAD + i * (colW + 60);
            ctx.save();
            ctx.font = font(700, 28);
            setSpacing(ctx, 5);
            ctx.fillStyle = 'rgba(255,255,255,0.7)';
            ctx.fillText(s.label.toUpperCase(), x, top + 30);
            ctx.restore();
            ctx.font = font(900, 64);
            ctx.fillStyle = '#fff';
            ctx.fillText(ellipsize(ctx, s.value, colW), x, top + 110);
        });

        footer(ctx, spec);
    }

    function heroCard(ctx, spec, theme, imgs) {
        kicker(ctx, spec.kicker, W / 2, 190, theme, 'center');

        var glow = theme.tint || theme.c1;
        if (spec.round) {
            var cx = W / 2, cy = 720, r = 330;
            ctx.save();
            ctx.shadowColor = rgba(glow, 0.8);
            ctx.shadowBlur = 140;
            var hh = hue(spec.title);
            var g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
            g.addColorStop(0, 'hsl(' + hh + ',80%,62%)');
            g.addColorStop(1, 'hsl(' + (hh + 70) + ',80%,40%)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
            ctx.fillStyle = '#fff';
            ctx.font = font(900, 250);
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(initials(spec.title), cx, cy + 10);
            ctx.textAlign = 'left';
            ctx.textBaseline = 'alphabetic';
        } else {
            poster(ctx, imgs[0], spec.title, W / 2 - 300, 270, 600, 900, 0, glow);
            // rank badge
            ctx.save();
            ctx.fillStyle = rgba(theme.accent, 1);
            ctx.shadowColor = 'rgba(0,0,0,0.4)';
            ctx.shadowBlur = 30;
            ctx.beginPath();
            ctx.arc(W / 2 - 300 + 20, 290, 72, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
            ctx.fillStyle = '#141414';
            ctx.font = font(900, 80);
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('1', W / 2 - 280, 296);
            ctx.textAlign = 'left';
            ctx.textBaseline = 'alphabetic';
        }

        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        var size = 112;
        ctx.font = font(900, size);
        var ls = lines(ctx, spec.title, W - PAD * 2, 2);
        if (ls.length > 1) { size = 96; ctx.font = font(900, size); ls = lines(ctx, spec.title, W - PAD * 2, 2); }
        setSpacing(ctx, -size * 0.03);
        ls.forEach(function (l, i) { ctx.fillText(l, W / 2, 1330 + i * size * 1.02); });
        setSpacing(ctx, 0);
        ctx.textAlign = 'left';

        if (spec.sub) {
            ctx.font = font(500, 40, BODY);
            ctx.fillStyle = 'rgba(255,255,255,0.75)';
            ctx.textAlign = 'center';
            ctx.fillText(ellipsize(ctx, spec.sub, W - PAD * 2), W / 2, 1330 + ls.length * size * 1.02 + 20);
            ctx.textAlign = 'left';
        }

        // Centered chips
        var chips = spec.meta || [];
        ctx.font = font(600, 36, BODY);
        var widths = chips.map(function (c) { return ctx.measureText(c).width + 64; });
        var total = widths.reduce(function (a, b) { return a + b; }, 0) + Math.max(0, chips.length - 1) * 20;
        var x = (W - total) / 2;
        chips.forEach(function (c, i) { pill(ctx, c, x, 1600, theme); x += widths[i] + 20; });

        footer(ctx, spec);
    }

    function minutesCard(ctx, spec, theme) {
        kicker(ctx, 'My ' + spec.year + ' in minutes', PAD, 420, theme);
        var size = fitSize(ctx, spec.minutes, 900, 280, 140, W - PAD * 2);
        gradientText(ctx, spec.minutes, PAD - 6, 420 + size * 0.95, size, theme);

        var y = 420 + size * 0.95 + 110;
        ctx.fillStyle = '#fff';
        ctx.font = font(800, 60);
        lines(ctx, spec.unit, W - PAD * 2, 2).forEach(function (l, i) { ctx.fillText(l, PAD, y + i * 66); });
        y += 150;
        if (spec.line) {
            ctx.font = font(500, 42, BODY);
            ctx.fillStyle = 'rgba(255,255,255,0.8)';
            lines(ctx, spec.line, W - PAD * 2, 2).forEach(function (l, i) { ctx.fillText(l, PAD, y + i * 54); });
        }

        // Breakdown bar + legend
        var barY = 1240, barW = W - PAD * 2, x = PAD;
        ctx.save();
        roundRect(ctx, PAD, barY, barW, 56, 28);
        ctx.clip();
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        ctx.fillRect(PAD, barY, barW, 56);
        (spec.parts || []).forEach(function (p) {
            var w = barW * p.fraction;
            ctx.fillStyle = p.color;
            ctx.fillRect(x, barY, w, 56);
            x += w;
        });
        ctx.restore();

        (spec.parts || []).forEach(function (p, i) {
            var ly = barY + 150 + i * 84;
            ctx.fillStyle = p.color;
            ctx.beginPath();
            ctx.arc(PAD + 16, ly - 14, 16, 0, Math.PI * 2);
            ctx.fill();
            ctx.font = font(600, 42, BODY);
            ctx.fillStyle = 'rgba(255,255,255,0.8)';
            ctx.fillText(p.label, PAD + 52, ly);
            ctx.font = font(800, 42);
            ctx.fillStyle = '#fff';
            ctx.textAlign = 'right';
            ctx.fillText(p.value, W - PAD, ly);
            ctx.textAlign = 'left';
        });

        footer(ctx, spec);
    }

    function ageCard(ctx, spec, theme) {
        kicker(ctx, spec.kicker, PAD, 400, theme);
        gradientText(ctx, String(spec.age), PAD - 10, 760, 400, theme);

        var y = 900;
        ctx.fillStyle = '#fff';
        ctx.font = font(800, 58);
        var l1 = lines(ctx, spec.line1, W - PAD * 2, 3);
        l1.forEach(function (l, i) { ctx.fillText(l, PAD, y + i * 66); });
        y += l1.length * 66 + 30;
        if (spec.line2) {
            ctx.font = font(500, 42, BODY);
            ctx.fillStyle = 'rgba(255,255,255,0.8)';
            lines(ctx, spec.line2, W - PAD * 2, 2).forEach(function (l, i) { ctx.fillText(l, PAD, y + i * 54); });
        }

        var bars = spec.bars || [];
        if (bars.length) {
            var bx = PAD, by = 1360, bw = W - PAD * 2, bh = 300;
            roundRect(ctx, bx, by, bw, bh, 28);
            ctx.fillStyle = 'rgba(0,0,0,0.28)';
            ctx.fill();
            var inner = bw - 48, step = inner / bars.length, gap = Math.min(4, step * 0.2);
            bars.forEach(function (b, i) {
                var h = Math.max(4, (bh - 48) * b.height);
                ctx.fillStyle = b.zero ? 'rgba(255,255,255,0.08)' : (b.peak ? rgba(theme.accent, 1) : 'rgba(255,255,255,0.4)');
                ctx.fillRect(bx + 24 + i * step, by + bh - 24 - h, step - gap, h);
            });
            ctx.font = font(500, 30, BODY);
            ctx.fillStyle = 'rgba(255,255,255,0.6)';
            ctx.fillText(spec.axis[0], bx, by + bh + 50);
            ctx.textAlign = 'right';
            ctx.fillText(spec.axis[2], bx + bw, by + bh + 50);
            ctx.textAlign = 'center';
            ctx.fillStyle = rgba(theme.accent, 1);
            ctx.fillText(spec.axis[1], bx + bw / 2, by + bh + 50);
            ctx.textAlign = 'left';
        }

        footer(ctx, spec);
    }

    var CARDS = { summary: summaryCard, hero: heroCard, minutes: minutesCard, age: ageCard };

    function render(spec, theme) {
        var draw = CARDS[spec.kind];
        if (!draw) { return Promise.reject(new Error('Unknown card')); }
        var urls = (spec.art || []).map(function (a) { return a.url; });
        if (spec.posterUrl) { urls = [spec.posterUrl]; }

        return Promise.all([fontsReady()].concat(urls.map(loadImage))).then(function (loaded) {
            var imgs = loaded.slice(1);
            var canvas = document.createElement('canvas');
            canvas.width = W;
            canvas.height = H;
            var ctx = canvas.getContext('2d');
            background(ctx, theme, spec.year);
            draw(ctx, spec, theme, imgs);
            return new Promise(function (resolve, reject) {
                canvas.toBlob(function (blob) { if (blob) { resolve(blob); } else { reject(new Error('Could not create image')); } }, 'image/png');
            });
        });
    }

    window.WrappedShare = { render: render, width: W, height: H };
})();

package app.loggerhead.gamecamera;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Typeface;

/**
 * The scoreboard drawn into a live stream (and its local copy): the score card at the top and,
 * for a few seconds after a highlight, the play banner under it. Same look as the iPhone.
 */
final class ScoreOverlay {
    static final int WIDTH = 1200;
    static final int HEIGHT = 300;

    private ScoreOverlay() {}

    static Bitmap render(String title, String subtitle, String play) {
        Bitmap bitmap = Bitmap.createBitmap(WIDTH, HEIGHT, Bitmap.Config.ARGB_8888);
        if (isEmpty(title) && isEmpty(play)) return bitmap; // nothing to show yet
        Canvas canvas = new Canvas(bitmap);
        Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
        text.setTextAlign(Paint.Align.CENTER);
        Paint box = new Paint(Paint.ANTI_ALIAS_FLAG);

        if (!isEmpty(title)) {
            text.setTypeface(Typeface.DEFAULT_BOLD);
            text.setTextSize(64);
            String t = fit(text, title, WIDTH - 80);
            float titleWidth = text.measureText(t);
            text.setTypeface(Typeface.DEFAULT);
            text.setTextSize(36);
            String s = isEmpty(subtitle) ? "" : fit(text, subtitle, WIDTH - 80);
            float boxWidth = Math.min(WIDTH, Math.max(titleWidth, text.measureText(s)) + 64);
            float boxHeight = s.isEmpty() ? 104 : 156;
            box.setColor(Color.argb(170, 0, 0, 0));
            canvas.drawRoundRect(new RectF((WIDTH - boxWidth) / 2, 0, (WIDTH + boxWidth) / 2, boxHeight), 24, 24, box);
            text.setColor(Color.WHITE);
            text.setTypeface(Typeface.DEFAULT_BOLD);
            text.setTextSize(64);
            canvas.drawText(t, WIDTH / 2f, 76, text);
            if (!s.isEmpty()) {
                text.setTypeface(Typeface.DEFAULT);
                text.setTextSize(36);
                text.setColor(Color.rgb(229, 231, 235));
                canvas.drawText(s, WIDTH / 2f, 132, text);
            }
        }

        if (!isEmpty(play)) {
            text.setTypeface(Typeface.DEFAULT_BOLD);
            text.setTextSize(48);
            String p = fit(text, play, WIDTH - 80);
            float boxWidth = text.measureText(p) + 56;
            box.setColor(Color.rgb(250, 204, 21));
            canvas.drawRoundRect(new RectF((WIDTH - boxWidth) / 2, 176, (WIDTH + boxWidth) / 2, 256), 20, 20, box);
            text.setColor(Color.rgb(17, 24, 39));
            canvas.drawText(p, WIDTH / 2f, 233, text);
        }
        return bitmap;
    }

    static final int BAR_WIDTH = 1920;
    static final int BAR_HEIGHT = 240; // the bar is 136 tall; the play banner goes under it
    private static final int BAR_H = 136;

    /**
     * Full-width bar across the top of the frame: our team on the left (our server under it), the
     * score and set in the middle, the opponent on the right, a yellow dot by the serving team.
     * The play banner sits just under the bar for a few seconds. Same look as the iPhone.
     * serving: "home", "away" or "".
     */
    static Bitmap renderBar(String home, String away, String homeScore, String awayScore,
                            String info, String serving, String server, String play) {
        Bitmap bitmap = Bitmap.createBitmap(BAR_WIDTH, BAR_HEIGHT, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        final float W = BAR_WIDTH;
        boolean hasBar = !isEmpty(home) || !isEmpty(away);
        int yellow = Color.rgb(250, 204, 21);
        Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
        Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);

        if (hasBar) {
            fill.setColor(Color.argb(214, 5, 8, 12));
            canvas.drawRect(0, 0, W, BAR_H, fill);

            // Middle: score, and the set line under it.
            String scoreText = (isEmpty(homeScore) ? "0" : homeScore) + " – " + (isEmpty(awayScore) ? "0" : awayScore);
            text.setTextAlign(Paint.Align.CENTER);
            text.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
            text.setFakeBoldText(true);
            text.setTextSize(70);
            float scoreW = text.measureText(scoreText);
            Paint infoPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
            infoPaint.setTextAlign(Paint.Align.CENTER);
            infoPaint.setTypeface(Typeface.DEFAULT);
            infoPaint.setTextSize(26);
            infoPaint.setColor(Color.rgb(204, 214, 225));
            String infoText = info == null ? "" : info;
            float midW = Math.min(W / 3f, Math.max(scoreW, infoPaint.measureText(infoText)) + 84);
            float midX = (W - midW) / 2f;
            text.setColor(Color.WHITE);
            canvas.drawText(scoreText, W / 2f, baseline(text, 10, 86), text);
            text.setFakeBoldText(false);
            if (!infoText.isEmpty()) canvas.drawText(fit(infoPaint, infoText, midW), W / 2f, baseline(infoPaint, 96, 32), infoPaint);

            final float pad = 38, dot = 16, gap = 15, nameH = 56;
            boolean showServer = "home".equals(serving) && !isEmpty(server);
            Paint name = new Paint(Paint.ANTI_ALIAS_FLAG);
            name.setTypeface(Typeface.DEFAULT_BOLD);
            name.setTextSize(46);
            name.setColor(Color.WHITE);

            // Left: our team, with our server under it.
            float lx = pad;
            float nameY = showServer ? 14 : (BAR_H - nameH) / 2f;
            if ("home".equals(serving)) {
                fill.setColor(yellow);
                canvas.drawCircle(lx + dot / 2f, nameY + nameH / 2f, dot / 2f, fill);
                lx += dot + gap;
            }
            if (!isEmpty(home)) {
                name.setTextAlign(Paint.Align.LEFT);
                canvas.drawText(fit(name, home, midX - lx), lx, baseline(name, nameY, nameH), name);
            }
            if (showServer) {
                Paint sp = new Paint(Paint.ANTI_ALIAS_FLAG);
                sp.setTypeface(Typeface.DEFAULT);
                sp.setTextSize(36);
                sp.setColor(yellow);
                sp.setTextAlign(Paint.Align.LEFT);
                canvas.drawText(fit(sp, server, midX - pad), pad, baseline(sp, 74, 46), sp);
            }

            // Right: the opponent, right-aligned, dot on the outside.
            float rx = W - pad;
            float awayY = (BAR_H - nameH) / 2f;
            if ("away".equals(serving)) {
                fill.setColor(yellow);
                canvas.drawCircle(rx - dot / 2f, awayY + nameH / 2f, dot / 2f, fill);
                rx -= dot + gap;
            }
            if (!isEmpty(away)) {
                name.setTextAlign(Paint.Align.RIGHT);
                canvas.drawText(fit(name, away, rx - (midX + midW)), rx, baseline(name, awayY, nameH), name);
            }
        }

        if (!isEmpty(play)) {
            text.setTextAlign(Paint.Align.CENTER);
            text.setTypeface(Typeface.DEFAULT_BOLD);
            text.setTextSize(40);
            String p = fit(text, play, W - 120);
            float width = Math.min(W - 80, text.measureText(p) + 56);
            float top = hasBar ? BAR_H + 14 : 0;
            fill.setColor(yellow);
            canvas.drawRoundRect(new RectF((W - width) / 2f, top, (W + width) / 2f, top + 66), 16, 16, fill);
            text.setColor(Color.rgb(17, 24, 39));
            canvas.drawText(p, W / 2f, baseline(text, top + 8, 50), text);
        }
        return bitmap;
    }

    /** Baseline that centers one line of text vertically in [top, top + height]. */
    private static float baseline(Paint paint, float top, float height) {
        Paint.FontMetrics fm = paint.getFontMetrics();
        return top + (height - (fm.descent - fm.ascent)) / 2f - fm.ascent;
    }

    static final int BRAND_WIDTH = 600;
    static final int BRAND_HEIGHT = 112;

    /** Loggerhead wordmark on a light tag (the app's web assets carry the image). */
    static Bitmap renderBrand(Context context) {
        Bitmap bitmap = Bitmap.createBitmap(BRAND_WIDTH, BRAND_HEIGHT, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        Paint box = new Paint(Paint.ANTI_ALIAS_FLAG);
        box.setColor(Color.argb(225, 255, 255, 255));
        canvas.drawRoundRect(new RectF(0, 0, BRAND_WIDTH, BRAND_HEIGHT), 22, 22, box);
        Bitmap mark = null;
        try (java.io.InputStream in = context.getAssets().open("public/loggerhead-wordmark.png")) {
            mark = BitmapFactory.decodeStream(in);
        } catch (Exception ignored) {}
        if (mark != null) {
            float w = BRAND_WIDTH - 48;
            float h = w * mark.getHeight() / mark.getWidth();
            float top = (BRAND_HEIGHT - h) / 2;
            Paint p = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
            canvas.drawBitmap(mark, null, new RectF(24, top, 24 + w, top + h), p);
        } else {
            Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
            text.setTextAlign(Paint.Align.CENTER);
            text.setTypeface(Typeface.DEFAULT_BOLD);
            text.setTextSize(64);
            text.setColor(Color.rgb(15, 37, 64));
            canvas.drawText("LOGGERHEAD.APP", BRAND_WIDTH / 2f, 78, text);
        }
        return bitmap;
    }

    private static boolean isEmpty(String s) {
        return s == null || s.trim().isEmpty();
    }

    private static String fit(Paint paint, String s, float max) {
        if (max <= 0) return "";
        if (paint.measureText(s) <= max) return s;
        String out = s;
        while (out.length() > 1 && paint.measureText(out + "…") > max) out = out.substring(0, out.length() - 1);
        return out + "…";
    }
}

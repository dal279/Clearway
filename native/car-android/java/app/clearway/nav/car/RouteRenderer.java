package app.clearway.nav.car;

import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.view.Surface;
import androidx.annotation.NonNull;
import androidx.car.app.SurfaceCallback;
import androidx.car.app.SurfaceContainer;
import app.clearway.nav.CarNavStore;

/**
 * Draws the Android Auto map surface: the road ahead as a green line, heading-up, centred on the truck,
 * with the speed limit and current speed in the corner. (No street map underneath: the turn card and the
 * line are what the driver needs, and it works without any map tiles.)
 */
final class RouteRenderer implements SurfaceCallback {
    private static final double METERS_PER_PX = 2.5;
    private SurfaceContainer container;
    private Rect visible;
    private CarNavStore.NavState s = new CarNavStore.NavState();
    private final Paint casing = stroke(Color.rgb(10, 60, 45), 26);
    private final Paint line = stroke(Color.rgb(18, 145, 106), 16);
    private final Paint me = fill(Color.rgb(47, 129, 247));
    private final Paint meEdge = stroke(Color.WHITE, 5);
    private final Paint box = fill(Color.WHITE);
    private final Paint boxDark = fill(Color.rgb(29, 33, 39));
    private final Paint red = fill(Color.rgb(229, 72, 77));
    private final Paint ink = text(Color.BLACK, 44);
    private final Paint small = text(Color.BLACK, 18);
    private final Paint inkLight = text(Color.WHITE, 40);

    private static Paint stroke(int c, float w) {
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(c); p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(w);
        p.setStrokeCap(Paint.Cap.ROUND); p.setStrokeJoin(Paint.Join.ROUND);
        return p;
    }
    private static Paint fill(int c) { Paint p = new Paint(Paint.ANTI_ALIAS_FLAG); p.setColor(c); return p; }
    private static Paint text(int c, float size) {
        Paint p = fill(c); p.setTextSize(size); p.setTextAlign(Paint.Align.CENTER); p.setFakeBoldText(true); return p;
    }

    void setState(CarNavStore.NavState st) { s = st; draw(); }

    @Override public void onSurfaceAvailable(@NonNull SurfaceContainer c) { container = c; draw(); }
    @Override public void onSurfaceDestroyed(@NonNull SurfaceContainer c) { container = null; }
    @Override public void onVisibleAreaChanged(@NonNull Rect r) { visible = r; draw(); }
    @Override public void onStableAreaChanged(@NonNull Rect r) {}

    private void draw() {
        if (container == null) return;
        Surface surface = container.getSurface();
        if (surface == null || !surface.isValid()) return;
        Canvas c = surface.lockCanvas(null);
        try {
            c.drawColor(Color.rgb(236, 232, 224));
            Rect v = visible != null ? visible : new Rect(0, 0, container.getWidth(), container.getHeight());
            float cx = v.centerX(), cy = v.top + v.height() * 0.68f;
            if (s.navigating && s.hasPosition() && s.route.length > 1) {
                double rot = Double.isNaN(s.heading) ? 0 : Math.toRadians(s.heading);
                double kx = 111320 * Math.cos(Math.toRadians(s.lat)), ky = 110540;
                Path path = new Path();
                boolean first = true;
                for (double[] p : s.route) {
                    if (Double.isNaN(p[0])) continue;
                    double ex = (p[1] - s.lng) * kx, ny = (p[0] - s.lat) * ky;        // meters east / north of the truck
                    double rx = ex * Math.cos(rot) - ny * Math.sin(rot);               // heading-up
                    double ry = ex * Math.sin(rot) + ny * Math.cos(rot);
                    float x = (float) (cx + rx / METERS_PER_PX), y = (float) (cy - ry / METERS_PER_PX);
                    if (first) { path.moveTo(x, y); first = false; } else path.lineTo(x, y);
                }
                c.drawPath(path, casing);
                c.drawPath(path, line);
            }
            Path arrow = new Path();
            arrow.moveTo(cx, cy - 22); arrow.lineTo(cx + 16, cy + 16); arrow.lineTo(cx, cy + 8); arrow.lineTo(cx - 16, cy + 16); arrow.close();
            c.drawPath(arrow, me);
            c.drawPath(arrow, meEdge);
            drawSpeed(c, v);
        } finally {
            surface.unlockCanvasAndPost(c);
        }
    }

    private void drawSpeed(Canvas c, Rect v) {
        if (!s.navigating) return;
        float x = v.left + 20, y = v.bottom - 20;
        if (s.speedLimitMph > 0) {
            c.drawRoundRect(x, y - 96, x + 76, y, 10, 10, box);
            c.drawText("LIMIT", x + 38, y - 70, small);
            c.drawText(String.valueOf(s.speedLimitMph), x + 38, y - 22, ink);
            x += 90;
        }
        if (s.speedMph >= 0) {
            boolean over = s.speedLimitMph > 0 && s.speedMph > s.speedLimitMph + 5;
            c.drawRoundRect(x, y - 70, x + 96, y, 10, 10, over ? red : boxDark);
            c.drawText(String.valueOf(s.speedMph), x + 48, y - 20, inkLight);
        }
    }
}

package app.clearway.nav;

import android.os.Handler;
import android.os.Looper;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/** What the car screen shows, as sent by the web app once a second (see js/carbridge.js carPayload). */
public final class CarNavStore {
    public interface Listener {
        void onNavChanged(NavState state);
        default void onNavAlert(String text, String detail) {}
    }

    public static final class Step {
        public final String text, man, road;
        public final double distanceM;

        Step(JSONObject o) {
            text = o.optString("text", "");
            man = o.optString("man", "straight");
            road = o.optString("road", "");
            distanceM = o.optDouble("distanceM", 0);
        }
    }

    public static final class NavState {
        public boolean navigating;
        public double lat = Double.NaN, lng = Double.NaN, heading = Double.NaN;
        public Step step, next;
        public double remainingM, remainingS;
        public long etaMs;
        public String destination = "";
        public double[][] route = new double[0][];
        public int speedLimitMph = -1, speedMph = -1;
        public String alertText;

        public boolean hasPosition() { return !Double.isNaN(lat) && !Double.isNaN(lng); }
    }

    private static final CarNavStore INSTANCE = new CarNavStore();
    public static CarNavStore get() { return INSTANCE; }

    private final Handler main = new Handler(Looper.getMainLooper());
    private final List<Listener> listeners = new ArrayList<>();
    private NavState state = new NavState();
    private Runnable stopListener;

    public NavState state() { return state; }
    public void addListener(Listener l) { main.post(() -> { listeners.add(l); l.onNavChanged(state); }); }
    public void removeListener(Listener l) { main.post(() -> listeners.remove(l)); }
    public void setStopListener(Runnable r) { stopListener = r; }
    public void stopFromCar() { if (stopListener != null) stopListener.run(); }

    public void apply(JSONObject o) {
        NavState s = new NavState();
        s.navigating = o.optBoolean("navigating", false);
        JSONArray p = o.optJSONArray("position");
        if (p != null && p.length() == 2) { s.lat = p.optDouble(0); s.lng = p.optDouble(1); }
        s.heading = o.optDouble("heading", Double.NaN);
        JSONObject st = o.optJSONObject("step");
        if (st != null) s.step = new Step(st);
        JSONObject nx = o.optJSONObject("next");
        if (nx != null) s.next = new Step(nx);
        s.remainingM = o.optDouble("remainingM", 0);
        s.remainingS = o.optDouble("remainingS", 0);
        s.etaMs = o.optLong("etaMs", System.currentTimeMillis());
        s.destination = o.optString("destination", "");
        JSONArray r = o.optJSONArray("route");
        if (r != null) {
            s.route = new double[r.length()][];
            for (int i = 0; i < r.length(); i++) {
                JSONArray q = r.optJSONArray(i);
                s.route[i] = q == null ? new double[] {Double.NaN, Double.NaN} : new double[] {q.optDouble(0), q.optDouble(1)};
            }
        }
        if (o.has("speedLimitMph") && !o.isNull("speedLimitMph")) s.speedLimitMph = o.optInt("speedLimitMph", -1);
        if (o.has("speedMph") && !o.isNull("speedMph")) s.speedMph = o.optInt("speedMph", -1);
        JSONObject a = o.optJSONObject("alert");
        if (a != null) s.alertText = a.optString("text", null);
        main.post(() -> {
            state = s;
            for (Listener l : new ArrayList<>(listeners)) l.onNavChanged(s);
        });
    }

    public void alert(JSONObject o) {
        String text = o.optString("text", ""), detail = o.optString("detail", "");
        main.post(() -> { for (Listener l : new ArrayList<>(listeners)) l.onNavAlert(text, detail); });
    }
}

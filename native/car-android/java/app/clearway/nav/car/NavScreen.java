package app.clearway.nav.car;

import androidx.annotation.NonNull;
import androidx.car.app.AppManager;
import androidx.car.app.CarContext;
import androidx.car.app.CarToast;
import androidx.car.app.Screen;
import androidx.car.app.model.Action;
import androidx.car.app.model.ActionStrip;
import androidx.car.app.model.Alert;
import androidx.car.app.model.CarText;
import androidx.car.app.model.DateTimeWithZone;
import androidx.car.app.model.Distance;
import androidx.car.app.model.Template;
import androidx.car.app.navigation.NavigationManager;
import androidx.car.app.navigation.NavigationManagerCallback;
import androidx.car.app.navigation.model.Destination;
import androidx.car.app.navigation.model.MessageInfo;
import androidx.car.app.navigation.model.NavigationTemplate;
import androidx.car.app.navigation.model.RoutingInfo;
import androidx.car.app.navigation.model.Step;
import androidx.car.app.navigation.model.TravelEstimate;
import androidx.car.app.navigation.model.Trip;
import androidx.car.app.versioning.CarAppApiLevels;
import androidx.lifecycle.DefaultLifecycleObserver;
import androidx.lifecycle.LifecycleOwner;
import app.clearway.nav.CarNavStore;
import java.util.TimeZone;

/**
 * The Android Auto screen: the route drawn on the map surface, the next turn with its arrow and distance,
 * arrival time, warnings as alerts and a Stop button. Everything comes from the phone app via CarNavStore.
 */
public final class NavScreen extends Screen implements CarNavStore.Listener, DefaultLifecycleObserver {
    private final NavigationManager navigation;
    private final RouteRenderer renderer;
    private CarNavStore.NavState s = new CarNavStore.NavState();
    private boolean started;

    public NavScreen(@NonNull CarContext ctx) {
        super(ctx);
        renderer = new RouteRenderer();
        navigation = ctx.getCarService(NavigationManager.class);
        navigation.setNavigationManagerCallback(new NavigationManagerCallback() {
            @Override
            public void onStopNavigation() { CarNavStore.get().stopFromCar(); }

            @Override
            public void onAutoDriveEnabled() {}
        });
        getLifecycle().addObserver(this);
    }

    @Override
    public void onCreate(@NonNull LifecycleOwner owner) {
        getCarContext().getCarService(AppManager.class).setSurfaceCallback(renderer);
        CarNavStore.get().addListener(this);
    }

    @Override
    public void onDestroy(@NonNull LifecycleOwner owner) {
        CarNavStore.get().removeListener(this);
        if (started) { navigation.navigationEnded(); started = false; }
    }

    @Override
    public void onNavChanged(CarNavStore.NavState state) {
        s = state;
        renderer.setState(state);
        if (state.navigating && !started) { navigation.navigationStarted(); started = true; }
        if (!state.navigating && started) { navigation.navigationEnded(); started = false; }
        if (state.navigating && state.step != null) {
            try { navigation.updateTrip(trip(state)); } catch (RuntimeException ignored) { /* host may reject while not navigating */ }
        }
        invalidate();
    }

    @Override
    public void onNavAlert(String text, String detail) {
        CarContext c = getCarContext();
        if (c.getCarAppApiLevel() >= CarAppApiLevels.LEVEL_5) {
            Alert.Builder a = new Alert.Builder(Math.abs(text.hashCode()), CarText.create(text), 10_000);
            if (!detail.isEmpty()) a.setSubtitle(CarText.create(detail));
            c.getCarService(AppManager.class).showAlert(a.build());
        } else {
            CarToast.makeText(c, text, CarToast.LENGTH_LONG).show();
        }
    }

    @NonNull
    @Override
    public Template onGetTemplate() {
        NavigationTemplate.Builder b = new NavigationTemplate.Builder();
        b.setActionStrip(new ActionStrip.Builder()
                .addAction(new Action.Builder()
                        .setTitle(s.navigating ? "Stop" : "Clearway Truck GPS")
                        .setOnClickListener(() -> { if (s.navigating) CarNavStore.get().stopFromCar(); })
                        .build())
                .build());
        if (s.navigating && s.step != null) {
            b.setNavigationInfo(new RoutingInfo.Builder().setCurrentStep(step(s.step), distance(s.step.distanceM)).build());
            b.setDestinationTravelEstimate(estimate(s.remainingM, s.remainingS, s.etaMs));
        } else {
            b.setNavigationInfo(new MessageInfo.Builder("Plan a truck route on your phone")
                    .setText("Clearway Truck GPS shows it here when you start driving.").build());
        }
        return b.build();
    }

    private Step step(CarNavStore.Step st) {
        Step.Builder sb = new Step.Builder(st.text).setManeuver(Maneuvers.of(getCarContext(), st.man));
        if (!st.road.isEmpty()) sb.setRoad(st.road);
        return sb.build();
    }

    /** US units: feet when close, tenths of a mile otherwise */
    static Distance distance(double meters) {
        double miles = meters / 1609.344;
        if (miles < 0.2) return Distance.create(Math.round(meters / 0.3048 / 50) * 50, Distance.UNIT_FEET);
        return Distance.create(Math.round(miles * 10) / 10.0, Distance.UNIT_MILES);
    }

    private static TravelEstimate estimate(double meters, double seconds, long etaMs) {
        return new TravelEstimate.Builder(distance(meters), DateTimeWithZone.create(etaMs, TimeZone.getDefault()))
                .setRemainingTimeSeconds(Math.max(0, (long) seconds))
                .build();
    }

    private Trip trip(CarNavStore.NavState st) {
        double frac = st.remainingM > 0 ? Math.min(1, st.step.distanceM / st.remainingM) : 0;
        long stepSecs = (long) (st.remainingS * frac);
        TravelEstimate toStep = estimate(st.step.distanceM, stepSecs, System.currentTimeMillis() + stepSecs * 1000);
        String name = st.destination.isEmpty() ? "Destination" : st.destination;
        return new Trip.Builder()
                .addStep(step(st.step), toStep)
                .addDestination(new Destination.Builder().setName(name).build(), estimate(st.remainingM, st.remainingS, st.etaMs))
                .build();
    }
}

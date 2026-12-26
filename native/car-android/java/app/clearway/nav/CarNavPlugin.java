package app.clearway.nav;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The web app talks to the car screen through this plugin: CarNav.update(payload), CarNav.alert(alert),
 * and listens for "stopNavigation" when the driver presses Stop on the car screen.
 */
@CapacitorPlugin(name = "CarNav")
public class CarNavPlugin extends Plugin {
    @Override
    public void load() {
        CarNavStore.get().setStopListener(() -> notifyListeners("stopNavigation", new JSObject()));
    }

    @PluginMethod
    public void update(PluginCall call) {
        CarNavStore.get().apply(call.getData());
        call.resolve();
    }

    @PluginMethod
    public void alert(PluginCall call) {
        CarNavStore.get().alert(call.getData());
        call.resolve();
    }
}

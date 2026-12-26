package app.clearway.nav;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

/** Capacitor's activity, with the CarNav plugin registered so the web app can feed the Android Auto screen. */
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CarNavPlugin.class);
        super.onCreate(savedInstanceState);
    }
}

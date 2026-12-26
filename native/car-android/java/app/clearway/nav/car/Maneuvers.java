package app.clearway.nav.car;

import androidx.car.app.CarContext;
import androidx.car.app.model.CarIcon;
import androidx.car.app.navigation.model.Maneuver;
import androidx.core.graphics.drawable.IconCompat;
import app.clearway.nav.R;

/** Clearway's maneuver names (js/guidance.js MANEUVERS) as Android Auto maneuvers with arrow icons. */
final class Maneuvers {
    private Maneuvers() {}

    static int type(String man) {
        switch (man) {
            case "depart": return Maneuver.TYPE_DEPART;
            case "arrive": return Maneuver.TYPE_DESTINATION;
            case "slight-left": return Maneuver.TYPE_TURN_SLIGHT_LEFT;
            case "left": return Maneuver.TYPE_TURN_NORMAL_LEFT;
            case "sharp-left": return Maneuver.TYPE_TURN_SHARP_LEFT;
            case "slight-right": return Maneuver.TYPE_TURN_SLIGHT_RIGHT;
            case "right": return Maneuver.TYPE_TURN_NORMAL_RIGHT;
            case "sharp-right": return Maneuver.TYPE_TURN_SHARP_RIGHT;
            case "uturn": return Maneuver.TYPE_U_TURN_LEFT;
            case "keep-left": return Maneuver.TYPE_KEEP_LEFT;
            case "keep-right": return Maneuver.TYPE_KEEP_RIGHT;
            case "ramp-left": return Maneuver.TYPE_ON_RAMP_NORMAL_LEFT;
            case "ramp-right": return Maneuver.TYPE_ON_RAMP_NORMAL_RIGHT;
            case "exit-left": return Maneuver.TYPE_OFF_RAMP_NORMAL_LEFT;
            case "exit-right": return Maneuver.TYPE_OFF_RAMP_NORMAL_RIGHT;
            case "fork-left": return Maneuver.TYPE_FORK_LEFT;
            case "fork-right": return Maneuver.TYPE_FORK_RIGHT;
            case "merge": return Maneuver.TYPE_MERGE_SIDE_UNSPECIFIED;
            case "roundabout": return Maneuver.TYPE_ROUNDABOUT_ENTER_CCW;   // US roundabouts run counterclockwise
            default: return Maneuver.TYPE_STRAIGHT;
        }
    }

    static int icon(String man) {
        switch (man) {
            case "arrive": return R.drawable.ic_man_arrive;
            case "left": return R.drawable.ic_man_left;
            case "right": return R.drawable.ic_man_right;
            case "sharp-left": return R.drawable.ic_man_sharp_left;
            case "sharp-right": return R.drawable.ic_man_sharp_right;
            case "uturn": return R.drawable.ic_man_uturn;
            case "merge": return R.drawable.ic_man_merge;
            case "roundabout": return R.drawable.ic_man_roundabout;
            case "slight-left": case "keep-left": case "ramp-left": case "exit-left": case "fork-left": return R.drawable.ic_man_slight_left;
            case "slight-right": case "keep-right": case "ramp-right": case "exit-right": case "fork-right": return R.drawable.ic_man_slight_right;
            default: return R.drawable.ic_man_straight;
        }
    }

    static Maneuver of(CarContext ctx, String man) {
        CarIcon icon = new CarIcon.Builder(IconCompat.createWithResource(ctx, icon(man))).build();
        return new Maneuver.Builder(type(man)).setIcon(icon).build();
    }
}

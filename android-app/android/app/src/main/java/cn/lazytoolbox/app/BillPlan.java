package cn.lazytoolbox.app;

import java.util.Calendar;
import java.util.Locale;

/** The cycle belongs to the due date, even when the notice is in the preceding month. */
final class BillPlan {
    final long alarm;
    final String slot;
    final String day;

    private BillPlan(Calendar fire, String cycle) {
        alarm = fire.getTimeInMillis();
        slot = cycle;
        day = date(fire);
    }

    interface Checked { boolean done(String slot); }

    static String date(Calendar cal) {
        return String.format(Locale.US, "%04d-%02d-%02d", cal.get(Calendar.YEAR),
            cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH));
    }

    static BillPlan next(Calendar today, int hour, int minute, String target, int day,
                         int before, Checked checked, long earliest) {
        Calendar due = (Calendar) today.clone();
        due.set(Calendar.DAY_OF_MONTH, 1);
        due.set(Calendar.HOUR_OF_DAY, hour);
        due.set(Calendar.MINUTE, minute);
        due.set(Calendar.SECOND, 0);
        due.set(Calendar.MILLISECOND, 0);
        if (target != null) {
            if (!target.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) return null;
            due.set(Integer.parseInt(target.substring(0,4)), Integer.parseInt(target.substring(5,7))-1,
                Integer.parseInt(target.substring(8)));
            if (!date(due).equals(target)) return null;
        }
        for (int i = 0; i < (target == null ? 3 : 1); i++) {
            if (target == null) {
                due.set(Calendar.DAY_OF_MONTH, 1);
                if (i > 0) due.add(Calendar.MONTH, 1);
                due.set(Calendar.DAY_OF_MONTH, Math.min(day, due.getActualMaximum(Calendar.DAY_OF_MONTH)));
            }
            String cycle = target == null ? date(due).substring(0, 7) : target;
            if (checked.done(cycle)) continue;
            Calendar fire = (Calendar) due.clone();
            fire.add(Calendar.DAY_OF_YEAR, -before);
            while (!fire.after(due)) {
                if (fire.getTimeInMillis() >= earliest && date(fire).compareTo(date(today)) >= 0) {
                    return new BillPlan(fire, cycle);
                }
                fire.add(Calendar.DAY_OF_YEAR, 1);
            }
        }
        return null;
    }
}

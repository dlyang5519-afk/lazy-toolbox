package cn.lazytoolbox.app;

import java.util.Calendar;

final class WaterPlan {
    private WaterPlan() {}

    private static int minute(Calendar time) {
        return time.get(Calendar.HOUR_OF_DAY) * 60 + time.get(Calendar.MINUTE);
    }

    private static boolean inside(int m, int from, int to) {
        return from <= to ? m >= from && m <= to : m >= from || m <= to;
    }

    static long next(long now, long last, int intervalMin, int[] startHM, int[] endHM) {
        long earliest = Math.max(now + 500L, (last > 0 ? last : now) + intervalMin * 60_000L);
        Calendar clock = Calendar.getInstance();
        clock.setTimeInMillis(earliest);
        int start = startHM[0] * 60 + startHM[1], end = endHM[0] * 60 + endHM[1];
        if (inside(minute(clock), start, end)) return earliest;
        if (minute(clock) > start) clock.add(Calendar.DAY_OF_YEAR, 1);
        clock.set(Calendar.HOUR_OF_DAY, startHM[0]);
        clock.set(Calendar.MINUTE, startHM[1]);
        clock.set(Calendar.SECOND, 0);
        clock.set(Calendar.MILLISECOND, 0);
        if (minute(clock) == start) return clock.getTimeInMillis();
        // A spring-forward gap swallowed the nominal start. Use the first real
        // minute in the window, possibly on the next local calendar day.
        clock.setTimeInMillis(earliest - earliest % 60000L);
        do { clock.add(Calendar.MINUTE, 1); } while (!inside(minute(clock), start, end));
        return clock.getTimeInMillis();
    }
}

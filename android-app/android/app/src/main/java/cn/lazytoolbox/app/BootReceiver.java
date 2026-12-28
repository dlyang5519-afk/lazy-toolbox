package cn.lazytoolbox.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        ReminderAlarmScheduler.rescheduleAll(context);
        LazyWidgetProvider.refreshAll(context);
        if (android.os.Build.VERSION.SDK_INT < 35 && Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) {
            ClipboardSyncService.startIfEnabled(context);
        }
    }
}

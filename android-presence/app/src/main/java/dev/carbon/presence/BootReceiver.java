package dev.carbon.presence;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (PresenceStore.isSyncEnabled(context)) {
            MediaListenerService.ensureBound(context);
            PresenceService.start(context);
        }
    }
}

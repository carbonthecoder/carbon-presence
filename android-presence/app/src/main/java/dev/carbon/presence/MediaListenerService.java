package dev.carbon.presence;

import android.app.Notification;
import android.content.ComponentName;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.Icon;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import java.lang.ref.WeakReference;
import java.util.List;
import java.util.Locale;

public class MediaListenerService extends NotificationListenerService {
    private static volatile WeakReference<MediaListenerService> instanceRef = new WeakReference<>(null);

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        instanceRef = new WeakReference<>(this);
        if (PresenceStore.isSyncEnabled(this)) {
            PresenceService.start(this);
        }
    }

    @Override
    public void onListenerDisconnected() {
        super.onListenerDisconnected();
        instanceRef = new WeakReference<>(null);
        if (PresenceStore.isAutoRebind(this) && isGranted(this)) {
            try {
                requestRebind(new ComponentName(this, MediaListenerService.class));
            } catch (Exception ignored) {}
        }
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null || sbn.getPackageName() == null) return;
        String pkg = sbn.getPackageName().toLowerCase(Locale.ROOT);
        if (PresenceStore.isPackageAllowed(this, sbn.getPackageName())
                || pkg.contains("spotify") || pkg.contains("music") || pkg.contains("netflix")
                || pkg.contains("prime") || pkg.contains("hotstar") || pkg.contains("disney")
                || pkg.contains("youtube") || pkg.contains("crunchyroll") || pkg.contains("stremio") || pkg.contains("smarttube")
                || pkg.contains("discord")) {
            PresenceService.triggerPoll(this);
        }
    }

    @Override
    public void onNotificationRemoved(StatusBarNotification sbn) {
        if (sbn == null || sbn.getPackageName() == null) return;
        String pkg = sbn.getPackageName().toLowerCase(Locale.ROOT);
        if (pkg.contains("discord")) {
            PresenceService.triggerPoll(this);
        }
    }

    public static boolean isDiscordInVoiceCall() {
        MediaListenerService svc = instanceRef.get();
        if (svc == null) return false;
        try {
            StatusBarNotification[] active = svc.getActiveNotifications();
            if (active == null) return false;
            for (StatusBarNotification sbn : active) {
                if (sbn == null || sbn.getPackageName() == null) continue;
                if (!sbn.getPackageName().toLowerCase(Locale.ROOT).contains("discord")) continue;
                Notification n = sbn.getNotification();
                if (n == null || n.extras == null) continue;
                if (!sbn.isOngoing() && !Notification.CATEGORY_CALL.equals(n.category)) continue;
                CharSequence t = n.extras.getCharSequence(Notification.EXTRA_TITLE);
                CharSequence sub = n.extras.getCharSequence(Notification.EXTRA_TEXT);
                String blob = ((t != null ? t.toString() : "") + " " + (sub != null ? sub.toString() : "")).toLowerCase(Locale.ROOT);
                if (Notification.CATEGORY_CALL.equals(n.category)
                        || blob.contains("voice") || blob.contains("call") || blob.contains("connected") || blob.contains("speaking")) {
                    return true;
                }
            }
        } catch (Exception ignored) {}
        return false;
    }

    public static boolean isBound() {
        return instanceRef.get() != null;
    }

    public static void ensureBound(Context ctx) {
        if (instanceRef.get() == null && isGranted(ctx) && PresenceStore.isAutoRebind(ctx)) {
            try {
                NotificationListenerService.requestRebind(new ComponentName(ctx, MediaListenerService.class));
            } catch (Exception ignored) {}
        }
    }

    public static String[] findNotificationMeta(String targetPkg) {
        MediaListenerService svc = instanceRef.get();
        if (svc == null || targetPkg == null) return null;
        try {
            StatusBarNotification[] active = svc.getActiveNotifications();
            if (active == null) return null;
            for (StatusBarNotification sbn : active) {
                if (sbn == null || !targetPkg.equalsIgnoreCase(sbn.getPackageName())) continue;
                Notification n = sbn.getNotification();
                if (n == null || n.extras == null) continue;
                CharSequence t = n.extras.getCharSequence(Notification.EXTRA_TITLE);
                CharSequence sub = n.extras.getCharSequence(Notification.EXTRA_TEXT);
                if (sub == null) sub = n.extras.getCharSequence(Notification.EXTRA_SUB_TEXT);
                String title = t != null ? t.toString().trim() : "";
                String text = sub != null ? sub.toString().trim() : "";
                if (!title.isEmpty()) return new String[]{title, text};
            }
        } catch (Exception ignored) {}
        return null;
    }

    public static Bitmap findNotificationBitmap(Context ctx, String targetPkg) {
        MediaListenerService svc = instanceRef.get();
        if (svc == null || targetPkg == null) return null;
        try {
            StatusBarNotification[] active = svc.getActiveNotifications();
            if (active == null) return null;
            for (StatusBarNotification sbn : active) {
                if (sbn == null || !targetPkg.equalsIgnoreCase(sbn.getPackageName())) continue;
                Notification n = sbn.getNotification();
                if (n == null || n.extras == null) continue;
                Object pic = n.extras.get(Notification.EXTRA_PICTURE);
                if (pic instanceof Bitmap) return (Bitmap) pic;
                Icon large = n.getLargeIcon();
                if (large != null) {
                    Drawable d = large.loadDrawable(ctx);
                    if (d instanceof BitmapDrawable) return ((BitmapDrawable) d).getBitmap();
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    public static String[] findOngoingOttNotification(Context ctx, List<String> videoPkgs) {
        MediaListenerService svc = instanceRef.get();
        if (svc == null) return null;
        try {
            StatusBarNotification[] active = svc.getActiveNotifications();
            if (active == null) return null;
            for (StatusBarNotification sbn : active) {
                if (sbn == null || sbn.getPackageName() == null) continue;
                String rawPkg = sbn.getPackageName();
                String pkg = rawPkg.toLowerCase(Locale.ROOT);
                if (pkg.contains("youtube.music")) continue;
                boolean isOtt = false;
                for (String vp : videoPkgs) {
                    if (pkg.contains(vp)) {
                        isOtt = true;
                        break;
                    }
                }
                boolean allowed = PresenceStore.isPackageAllowed(ctx, rawPkg);
                if (!allowed) continue;
                if (!isOtt && !"watching".equals(PresenceStore.getPackageKindOverride(ctx, rawPkg))) continue;
                Notification n = sbn.getNotification();
                if (n == null || n.extras == null) continue;
                boolean transport = Notification.CATEGORY_TRANSPORT.equals(n.category) || sbn.isOngoing();
                if (!transport) continue;
                CharSequence t = n.extras.getCharSequence(Notification.EXTRA_TITLE);
                CharSequence sub = n.extras.getCharSequence(Notification.EXTRA_TEXT);
                String title = t != null ? t.toString().trim() : "";
                String text = sub != null ? sub.toString().trim() : "";
                if (!title.isEmpty() && !title.equalsIgnoreCase("netflix")) {
                    return new String[]{rawPkg, title, text};
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    public static boolean isGranted(Context ctx) {
        String flat = Settings.Secure.getString(ctx.getContentResolver(), "enabled_notification_listeners");
        if (flat == null || flat.isEmpty()) return false;
        String target = new ComponentName(ctx, MediaListenerService.class).flattenToString();
        for (String item : flat.split(":")) {
            if (item.equalsIgnoreCase(target) || item.contains(ctx.getPackageName())) {
                return true;
            }
        }
        return false;
    }
}

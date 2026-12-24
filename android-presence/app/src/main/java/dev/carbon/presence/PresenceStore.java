package dev.carbon.presence;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Process;
import org.json.JSONArray;
import org.json.JSONObject;
import java.text.SimpleDateFormat;
import java.util.Arrays;
import java.util.Date;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

public final class PresenceStore {
    private static final String PREF = "carbon_presence_prefs";
    private static final String KEY_URL = "hub_url";
    private static final String KEY_TOKEN = "device_token";
    private static final String KEY_ENABLED = "sync_enabled";
    private static final String KEY_QUEUE = "completed_queue";
    private static final String KEY_STATUS = "last_status";
    private static final String KEY_LAST_SYNC = "last_sync_ts";

    private static final String KEY_SHARE_MUSIC = "share_music";
    private static final String KEY_SHARE_VIDEO = "share_video";
    private static final String KEY_SHARE_DISCORD = "share_discord";
    private static final String KEY_SHARE_BATTERY = "share_battery";
    private static final String KEY_SKIP_SHORTS = "skip_shorts";
    private static final String KEY_AUTO_REBIND = "auto_rebind";
    private static final String KEY_TV_SLEEP_CLEAR = "tv_sleep_clear";
    private static final String KEY_SNOOZE_UNTIL = "snooze_until_ms";
    private static final String KEY_ALLOWED_INIT = "allowlist_initialized";
    private static final String KEY_ALLOWED_PKGS = "allowed_packages";
    private static final String KEY_PKG_KIND_PREFIX = "pkg_kind_";
    private static final String KEY_PKG_TEXT_PREFIX = "pkg_text_";
    private static final String KEY_GLOBAL_TEXT = "global_custom_text";

    private static final String KEY_SCREEN_DATE = "screen_date";
    private static final String KEY_SCREEN_MS = "screen_total_ms";
    private static final String KEY_CUR_APP_PKG = "cur_app_pkg";
    private static final String KEY_CUR_APP_START = "cur_app_start_ms";
    private static final String KEY_CUR_APP_SEEN = "cur_app_seen_ms";

    private static final Set<String> DEFAULT_MAIN_ALLOWED = new HashSet<>(Arrays.asList(
            "com.spotify.music",
            "com.google.android.apps.youtube.music",
            "com.apple.android.music",
            "com.netflix.mediaclient",
            "com.netflix.ninja",
            "com.amazon.avod.thirdpartyclient",
            "com.amazon.amazonvideo.livingroom",
            "in.startv.hotstar",
            "com.google.android.youtube",
            "com.google.android.youtube.tv",
            "com.teamsmart.videomanager.tv",
            "com.stremio.one",
            "com.plexapp.android",
            "org.jellyfin.mobile",
            "com.crunchyroll.crunchyroid",
            "com.brave.browser",
            "com.android.chrome"
    ));

    private PresenceStore() {}

    public static boolean isPrivateProfile() {
        return (Process.myUid() / 100000) != 0;
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    public static String getHubUrl(Context ctx) {
        String s = prefs(ctx).getString(KEY_URL, null);
        return (s != null && !s.trim().isEmpty()) ? s.trim() : BuildConfig.DEFAULT_HUB_URL;
    }

    public static void setHubUrl(Context ctx, String url) {
        prefs(ctx).edit().putString(KEY_URL, url == null ? "" : url.trim()).apply();
    }

    public static String getToken(Context ctx) {
        String s = prefs(ctx).getString(KEY_TOKEN, null);
        return (s != null && !s.trim().isEmpty()) ? s.trim() : BuildConfig.DEFAULT_DEVICE_TOKEN;
    }

    public static void setToken(Context ctx, String token) {
        prefs(ctx).edit().putString(KEY_TOKEN, token == null ? "" : token.trim()).apply();
    }

    public static boolean isSyncEnabled(Context ctx) { return prefs(ctx).getBoolean(KEY_ENABLED, true); }
    public static void setSyncEnabled(Context ctx, boolean enabled) { prefs(ctx).edit().putBoolean(KEY_ENABLED, enabled).apply(); }

    public static boolean isShareMusic(Context ctx) { return prefs(ctx).getBoolean(KEY_SHARE_MUSIC, true); }
    public static void setShareMusic(Context ctx, boolean v) { prefs(ctx).edit().putBoolean(KEY_SHARE_MUSIC, v).apply(); }

    public static boolean isShareVideo(Context ctx) { return prefs(ctx).getBoolean(KEY_SHARE_VIDEO, true); }
    public static void setShareVideo(Context ctx, boolean v) { prefs(ctx).edit().putBoolean(KEY_SHARE_VIDEO, v).apply(); }

    public static boolean isShareDiscord(Context ctx) { return prefs(ctx).getBoolean(KEY_SHARE_DISCORD, true); }
    public static void setShareDiscord(Context ctx, boolean v) { prefs(ctx).edit().putBoolean(KEY_SHARE_DISCORD, v).apply(); }

    public static boolean isShareBattery(Context ctx) { return prefs(ctx).getBoolean(KEY_SHARE_BATTERY, !isPrivateProfile()); }
    public static void setShareBattery(Context ctx, boolean v) { prefs(ctx).edit().putBoolean(KEY_SHARE_BATTERY, v).apply(); }

    public static boolean isSkipShorts(Context ctx) { return prefs(ctx).getBoolean(KEY_SKIP_SHORTS, true); }
    public static void setSkipShorts(Context ctx, boolean v) { prefs(ctx).edit().putBoolean(KEY_SKIP_SHORTS, v).apply(); }

    public static boolean isAutoRebind(Context ctx) { return prefs(ctx).getBoolean(KEY_AUTO_REBIND, true); }
    public static void setAutoRebind(Context ctx, boolean v) { prefs(ctx).edit().putBoolean(KEY_AUTO_REBIND, v).apply(); }

    public static boolean isTvSleepClear(Context ctx) { return prefs(ctx).getBoolean(KEY_TV_SLEEP_CLEAR, true); }
    public static void setTvSleepClear(Context ctx, boolean v) { prefs(ctx).edit().putBoolean(KEY_TV_SLEEP_CLEAR, v).apply(); }

    public static long getSnoozeUntil(Context ctx) { return prefs(ctx).getLong(KEY_SNOOZE_UNTIL, 0L); }
    public static void setSnoozeUntil(Context ctx, long ts) { prefs(ctx).edit().putLong(KEY_SNOOZE_UNTIL, ts).apply(); }
    public static boolean isSnoozed(Context ctx) { return getSnoozeUntil(ctx) > System.currentTimeMillis(); }

    public static String getPackageKindOverride(Context ctx, String pkg) {
        if (pkg == null) return "";
        String v = prefs(ctx).getString(KEY_PKG_KIND_PREFIX + pkg, "");
        return v != null ? v : "";
    }

    public static void setPackageKindOverride(Context ctx, String pkg, String kind) {
        if (pkg == null) return;
        prefs(ctx).edit().putString(KEY_PKG_KIND_PREFIX + pkg, kind == null ? "" : kind).apply();
    }

    public static String getPackageCustomText(Context ctx, String pkg) {
        if (pkg == null) return "";
        String v = prefs(ctx).getString(KEY_PKG_TEXT_PREFIX + pkg, "");
        return v != null ? v : "";
    }

    public static void setPackageCustomText(Context ctx, String pkg, String text) {
        if (pkg == null) return;
        prefs(ctx).edit().putString(KEY_PKG_TEXT_PREFIX + pkg, text == null ? "" : text.trim()).apply();
    }

    public static String getGlobalCustomText(Context ctx) {
        String v = prefs(ctx).getString(KEY_GLOBAL_TEXT, "");
        return v != null ? v : "";
    }

    public static void setGlobalCustomText(Context ctx, String text) {
        prefs(ctx).edit().putString(KEY_GLOBAL_TEXT, text == null ? "" : text.trim()).apply();
    }

    public static synchronized Set<String> getAllowedPackages(Context ctx) {
        SharedPreferences p = prefs(ctx);
        if (!p.getBoolean(KEY_ALLOWED_INIT, false)) {
            Set<String> seed = isPrivateProfile() ? new HashSet<>() : new HashSet<>(DEFAULT_MAIN_ALLOWED);
            p.edit().putBoolean(KEY_ALLOWED_INIT, true).putStringSet(KEY_ALLOWED_PKGS, seed).apply();
            return seed;
        }
        Set<String> saved = p.getStringSet(KEY_ALLOWED_PKGS, null);
        return saved != null ? new HashSet<>(saved) : new HashSet<>();
    }

    public static synchronized void setAllowedPackages(Context ctx, Set<String> pkgs) {
        prefs(ctx).edit()
                .putBoolean(KEY_ALLOWED_INIT, true)
                .putStringSet(KEY_ALLOWED_PKGS, new HashSet<>(pkgs))
                .apply();
    }

    public static boolean isPackageAllowed(Context ctx, String pkg) {
        if (pkg == null || pkg.isEmpty()) return false;
        return getAllowedPackages(ctx).contains(pkg);
    }

    public static synchronized int[] recordScreenUsage(Context ctx, String pkg, long nowMs, boolean interactive) {
        SharedPreferences p = prefs(ctx);
        String today = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date(nowMs));
        String storedDate = p.getString(KEY_SCREEN_DATE, "");
        long totalMs = today.equals(storedDate) ? p.getLong(KEY_SCREEN_MS, 0L) : 0L;

        String prevPkg = p.getString(KEY_CUR_APP_PKG, "");
        long appStart = p.getLong(KEY_CUR_APP_START, nowMs);
        long lastSeen = p.getLong(KEY_CUR_APP_SEEN, nowMs);

        if (interactive && pkg != null && !pkg.isEmpty()) {
            long delta = Math.max(0L, Math.min(15000L, nowMs - lastSeen));
            totalMs += delta;
            if (!pkg.equals(prevPkg) || !today.equals(storedDate)) {
                appStart = nowMs;
            }
        } else {
            pkg = "";
            appStart = nowMs;
        }

        p.edit()
                .putString(KEY_SCREEN_DATE, today)
                .putLong(KEY_SCREEN_MS, totalMs)
                .putString(KEY_CUR_APP_PKG, pkg)
                .putLong(KEY_CUR_APP_START, appStart)
                .putLong(KEY_CUR_APP_SEEN, nowMs)
                .apply();

        int elapsedMin = (pkg != null && !pkg.isEmpty()) ? (int) Math.max(0L, (nowMs - appStart) / 60000L) : 0;
        int totalMin = (int) Math.max(0L, totalMs / 60000L);
        return new int[]{elapsedMin, totalMin};
    }

    public static String getLastStatus(Context ctx) {
        String s = prefs(ctx).getString(KEY_STATUS, "waiting for first sync");
        return s != null ? s : "";
    }

    public static long getLastSyncTs(Context ctx) { return prefs(ctx).getLong(KEY_LAST_SYNC, 0L); }

    public static void setLastResult(Context ctx, String status, boolean syncedNow) {
        SharedPreferences.Editor ed = prefs(ctx).edit().putString(KEY_STATUS, status);
        if (syncedNow) ed.putLong(KEY_LAST_SYNC, System.currentTimeMillis());
        ed.apply();
    }

    public static synchronized void enqueueCompleted(Context ctx, JSONObject track) {
        JSONArray arr = loadQueue(ctx);
        arr.put(track);
        JSONArray trimmed = new JSONArray();
        int start = Math.max(0, arr.length() - 25);
        for (int i = start; i < arr.length(); i++) {
            trimmed.put(arr.opt(i));
        }
        prefs(ctx).edit().putString(KEY_QUEUE, trimmed.toString()).apply();
    }

    public static synchronized JSONObject peekCompleted(Context ctx) {
        JSONArray arr = loadQueue(ctx);
        return arr.length() > 0 ? arr.optJSONObject(0) : null;
    }

    public static synchronized void popCompleted(Context ctx) {
        JSONArray arr = loadQueue(ctx);
        if (arr.length() == 0) return;
        JSONArray next = new JSONArray();
        for (int i = 1; i < arr.length(); i++) {
            next.put(arr.opt(i));
        }
        prefs(ctx).edit().putString(KEY_QUEUE, next.toString()).apply();
    }

    public static int queueSize(Context ctx) { return loadQueue(ctx).length(); }

    private static JSONArray loadQueue(Context ctx) {
        String raw = prefs(ctx).getString(KEY_QUEUE, "[]");
        try {
            return new JSONArray(raw != null ? raw : "[]");
        } catch (Exception e) {
            return new JSONArray();
        }
    }
}

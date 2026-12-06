package com.goalninety.tv;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.Context;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.Normalizer;
import java.util.Locale;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

public class GoalMonitorService extends Service {
    public static final String PREFS = "goalninety_native";
    public static final String KEY_FAVORITES = "favorites_json";
    private static final String KEY_SCORES = "live_scores_json";
    private static final String API = "https://goalninety-api.davidijoficial.workers.dev/api/live";
    private static final String STATUS_CHANNEL = "gn_monitor";
    private static final String GOAL_CHANNEL = "gn_goals";
    private ScheduledExecutorService executor;
    private NotificationManager manager;

    @Override
    public void onCreate() {
        super.onCreate();
        manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        createChannels();
        startForeground(900, buildMonitorNotification());
        executor = Executors.newSingleThreadScheduledExecutor();
        executor.scheduleWithFixedDelay(this::checkScores, 2, 30, TimeUnit.SECONDS);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    private void createChannels() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel monitor = new NotificationChannel(
                STATUS_CHANNEL, "GOALNINETY · Seguimiento en directo",
                NotificationManager.IMPORTANCE_LOW);
            monitor.setDescription("Mantiene activo el seguimiento de los marcadores.");
            monitor.setSound(null, null);
            manager.createNotificationChannel(monitor);

            NotificationChannel goals = new NotificationChannel(
                GOAL_CHANNEL, "GOALNINETY · Avisos de gol",
                NotificationManager.IMPORTANCE_HIGH);
            goals.setDescription("Avisos cuando marca uno de tus equipos favoritos.");
            goals.enableVibration(true);
            Uri sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            goals.setSound(sound, Notification.AUDIO_ATTRIBUTES_DEFAULT);
            manager.createNotificationChannel(goals);
        }
    }

    private Notification buildMonitorNotification() {
        Intent open = new Intent(this, MainActivity.class);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pending = PendingIntent.getActivity(this, 1, open, flags);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
            ? new Notification.Builder(this, STATUS_CHANNEL)
            : new Notification.Builder(this);
        return builder.setSmallIcon(R.drawable.ic_ball)
            .setContentTitle("GOALNINETY activo")
            .setContentText("Vigilando los goles de tus equipos favoritos")
            .setOngoing(true)
            .setContentIntent(pending)
            .build();
    }

    private void checkScores() {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(API).openConnection();
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(10000);
            connection.setRequestProperty("Accept", "application/json");
            try (InputStream stream = connection.getInputStream();
                 BufferedReader reader = new BufferedReader(new InputStreamReader(stream, "UTF-8"))) {
                StringBuilder body = new StringBuilder();
                String line;
                while ((line = reader.readLine()) != null) body.append(line);
                processScores(new JSONArray(body.toString()));
            }
        } catch (Exception ignored) {
            // A temporary network error is retried on the next scheduled check.
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void processScores(JSONArray live) throws Exception {
        android.content.SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        JSONObject previous = new JSONObject(prefs.getString(KEY_SCORES, "{}"));
        JSONObject current = new JSONObject();
        JSONObject favoriteRoot = new JSONObject(prefs.getString(KEY_FAVORITES, "{}"));
        JSONObject favoriteTeams = favoriteRoot.optJSONObject("teams");
        if (favoriteTeams == null) favoriteTeams = new JSONObject();

        for (int i = 0; i < live.length(); i++) {
            JSONObject match = live.optJSONObject(i);
            if (match == null) continue;
            String id = match.optString("id", "");
            if (id.isEmpty()) id = match.optString("date", "") + "_" + (match.optJSONObject("home_team") == null ? "" : match.optJSONObject("home_team").optString("name", "")) + "_" + (match.optJSONObject("away_team") == null ? "" : match.optJSONObject("away_team").optString("name", ""));
            JSONObject homeTeam = match.optJSONObject("home_team");
            JSONObject awayTeam = match.optJSONObject("away_team");
            if (homeTeam == null) homeTeam = new JSONObject();
            if (awayTeam == null) awayTeam = new JSONObject();
            String homeName = homeTeam.optString("name", "Local");
            String awayName = awayTeam.optString("name", "Visitante");
            int home = match.optInt("home_score", 0);
            int away = match.optInt("away_score", 0);

            JSONObject score = new JSONObject();
            score.put("home", home);
            score.put("away", away);
            score.put("homeName", homeName);
            score.put("awayName", awayName);
            current.put(id, score);

            JSONObject old = previous.optJSONObject(id);
            if (old != null) {
                StringBuilder scored = new StringBuilder();
                if (home > old.optInt("home", home) && isFavorite(favoriteTeams, homeName)) {
                    scored.append(homeName);
                }
                if (away > old.optInt("away", away) && isFavorite(favoriteTeams, awayName)) {
                    if (scored.length() > 0) scored.append(" y ");
                    scored.append(awayName);
                }
                if (scored.length() > 0) {
                    postGoal(scored + " · " + home + " – " + away, id.hashCode());
                }
            }
        }
        prefs.edit().putString(KEY_SCORES, current.toString()).apply();
    }

    private boolean isFavorite(JSONObject favorites, String teamName) {
        String wanted = normalize(teamName);
        java.util.Iterator<String> keys = favorites.keys();
        while (keys.hasNext()) {
            JSONObject item = favorites.optJSONObject(keys.next());
            if (item != null && wanted.equals(normalize(item.optString("name", "")))) return true;
        }
        return false;
    }

    private String normalize(String value) {
        String clean = Normalizer.normalize(value == null ? "" : value, Normalizer.Form.NFD)
            .replaceAll("\\p{M}+", "").toLowerCase(Locale.ROOT)
            .replaceAll("[^a-z0-9]+", " ").trim();
        return clean;
    }

    private void postGoal(String message, int id) {
        Intent open = new Intent(this, MainActivity.class);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pending = PendingIntent.getActivity(this, id, open, flags);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
            ? new Notification.Builder(this, GOAL_CHANNEL)
            : new Notification.Builder(this);
        Notification notification = builder.setSmallIcon(R.drawable.ic_ball)
            .setContentTitle("¡GOOOL! ⚽")
            .setContentText(message)
            .setStyle(new Notification.BigTextStyle().bigText(message))
            .setAutoCancel(true)
            .setContentIntent(pending)
            .setDefaults(Notification.DEFAULT_ALL)
            .build();
        manager.notify(id, notification);
    }

    @Override
    public void onDestroy() {
        if (executor != null) executor.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}

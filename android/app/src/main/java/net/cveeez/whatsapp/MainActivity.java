package net.cveeez.whatsapp;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        createNotificationChannels();
    }

    private void createNotificationChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = getSystemService(NotificationManager.class);

            // Loud 2-second customer alert. A channel's sound is frozen once created, so this is a NEW
            // id instead of an edit of "whatsapp_messages" (kept below for older server payloads).
            // The ringtone usage follows the phone's ring volume and silent mode, unlike a plain
            // notification sound which most people leave quiet. The JS side reports this channel on the
            // device doc (src/lib/native/push.ts) and the server only targets it for those devices.
            NotificationChannel urgentChannel = new NotificationChannel(
                "whatsapp_urgent",
                "تنبيه واتساب (صوت عالي)",
                NotificationManager.IMPORTANCE_HIGH
            );
            urgentChannel.setDescription("صوت عالي لمدة ثانيتين لما عميل يبعت رسالة");
            urgentChannel.setSound(
                Uri.parse("android.resource://" + getPackageName() + "/" + R.raw.new_message_alert),
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            );
            urgentChannel.enableVibration(true);
            urgentChannel.setVibrationPattern(new long[] {0, 600, 200, 600, 200, 600});
            urgentChannel.enableLights(true);
            urgentChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            manager.createNotificationChannel(urgentChannel);

            // Main WhatsApp messages channel
            NotificationChannel msgChannel = new NotificationChannel(
                "whatsapp_messages",
                "رسائل واتساب",
                NotificationManager.IMPORTANCE_HIGH
            );
            msgChannel.setDescription("إشعارات الرسائل الجديدة");
            msgChannel.enableVibration(true);
            msgChannel.enableLights(true);
            manager.createNotificationChannel(msgChannel);

            // Tasks channel
            NotificationChannel taskChannel = new NotificationChannel(
                "tasks",
                "المهام",
                NotificationManager.IMPORTANCE_DEFAULT
            );
            taskChannel.setDescription("إشعارات المهام");
            manager.createNotificationChannel(taskChannel);

            // Default fallback channel
            NotificationChannel defaultChannel = new NotificationChannel(
                "default",
                "عام",
                NotificationManager.IMPORTANCE_DEFAULT
            );
            manager.createNotificationChannel(defaultChannel);
        }
    }
}

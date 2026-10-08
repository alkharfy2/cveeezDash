package net.cveeez.whatsapp;

import android.app.NotificationChannel;
import android.app.NotificationManager;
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

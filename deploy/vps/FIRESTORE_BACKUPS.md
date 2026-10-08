# نسخ Firestore الاحتياطية

`/api/cron/firestore-backup` يظل يعمل يوميًا الساعة 03:00 UTC. ينشئ جدول نسخ يوميًا مُدارًا باحتفاظ 30 يومًا إذا لم يوجد، أو يمدّ الاحتفاظ الأقصر. لا يقلّل احتفاظًا أطول ولا يغيّر الجدول الأسبوعي.

التصدير القديم إلى Cloud Storage يقرأ كل مستند ويُحاسب عليه. النسخ المُدارة تُحاسب على التخزين والاستعادة. التفاصيل: [النسخ المُدارة](https://docs.cloud.google.com/firestore/native/docs/backups)، [تكلفة التصدير](https://docs.cloud.google.com/firestore/native/docs/manage-data/export-import).

يستمر التصدير كحماية أثناء الإعداد أو فشل الصلاحيات، ولا يتوقف إلا بعد التحقق من نسخة `READY` غير منتهية لقاعدة البيانات الحالية خلال آخر 36 ساعة، باحتفاظ 30 يومًا على الأقل من تاريخ النسخة. مدّ الجدول لا يمدّ احتفاظ النسخ القديمة، لذلك ينتظر المسار نسخة مكتملة بالاحتفاظ الجديد. السماح بـ36 ساعة يستوعب اختلاف توقيت النسخ اليومي الذي تحدده Google. الرد يعرض `mode` و`backup_snapshot_time` و`warnings`؛ وضع `export_fallback` يعني أن تكلفة قراءات التصدير ما زالت موجودة. طلبات التشغيل المتزامنة تشترك داخل العملية، ويُفحص سجل العمليات لتجنب تكرار تصدير نفس اليوم. فشل قراءة سجل العمليات قد يسمح بتصدير مكرر حفاظًا على وجود نسخة.

الأدوار اللازمة لحساب خدمة التطبيق:

- `roles/datastore.backupSchedulesAdmin` لإدارة الجدول وقراءة هوية قاعدة البيانات.
- `roles/datastore.backupsViewer` للتحقق من النسخ المكتملة.
- `roles/datastore.importExportAdmin` يستمر مطلوبًا للتصدير الاحتياطي أثناء الانتقال.

المسار لا يغيّر IAM. إذا كانت الصلاحيات ناقصة، يوضح الأدوار في التحذير ويحتفظ بالتصدير. تحقق بعد النشر:

```bash
gcloud firestore backups schedules list --database='(default)' --project=cveeezdashfinal
gcloud firestore backups list --project=cveeezdashfinal --format='table(name,database,databaseUid,state,snapshotTime,expireTime)'
```

هذه النسخ داخل Firestore في موقع قاعدة البيانات، وليست ملفات جديدة في bucket التصدير. [استعادة النسخة المُدارة](https://docs.cloud.google.com/firestore/native/docs/backups#restore_data_from_a_database_backup) تنشئ قاعدة بيانات جديدة؛ احتفظ بقواعد الأمان وسياسات TTL من الريبو، إذ لا تشملها النسخة. ملفات التصدير القديمة تظل تحت دورة الحياة السابقة في الـbucket ولا يحذفها هذا التغيير.

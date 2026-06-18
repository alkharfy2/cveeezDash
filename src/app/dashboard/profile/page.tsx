'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api-client';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { useToast } from '@/hooks/use-toast';
import { useUser, useAuth, useFirestore } from '@/firebase';
import { updateProfile, updatePassword, signOut } from 'firebase/auth';
import { doc, updateDoc } from 'firebase/firestore';
import { User, Mail, Phone, Loader2, Save, LogOut, Lock, Eye, EyeOff, Camera, ImagePlus, Trash2, CheckCircle2, Shield } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { NotificationSettings } from '@/components/notifications/NotificationSettings';

const ROLE_LABELS: Record<string, { label: string; color: string }> = {
  admin: { label: 'مدير', color: 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20' },
  moderator: { label: 'مشرف', color: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20' },
  designer: { label: 'مصمم', color: 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20' },
  client: { label: 'عميل', color: 'bg-gray-500/10 text-gray-600 dark:text-gray-400 border-gray-500/20' },
  team_leader: { label: 'قائد فريق', color: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20' },
  designer_manager: { label: 'مدير المصممين', color: 'bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/20' },
  moderator_manager: { label: 'مدير المشرفين', color: 'bg-teal-500/10 text-teal-600 dark:text-teal-400 border-teal-500/20' },
};

export default function ProfilePage() {
  const router = useRouter();
  const { user: currentUser, loading: userLoading } = useUser();
  const auth = useAuth();
  const firestore = useFirestore();
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Profile state
  const [name, setName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [photoURL, setPhotoURL] = useState('');

  // Password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  // UI state
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [loadingPassword, setLoadingPassword] = useState(false);
  const [loadingSignOut, setLoadingSignOut] = useState(false);
  const [loadingPhotoUpload, setLoadingPhotoUpload] = useState(false);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);
  const [passwordSaved, setPasswordSaved] = useState(false);

  const [profileErrors, setProfileErrors] = useState<Record<string, string>>({});
  const [passwordErrors, setPasswordErrors] = useState<Record<string, string>>({});
  const [profileTouched, setProfileTouched] = useState<Record<string, boolean>>({});
  const [passwordTouched, setPasswordTouched] = useState<Record<string, boolean>>({});

  // Load user data
  useEffect(() => {
    if (currentUser) {
      setName(currentUser.name || '');
      setPhoneNumber(currentUser.phoneNumber || '');
      setPhotoURL(currentUser.photoURL || '');
    }
  }, [currentUser]);

  // Profile validation
  const validateProfileField = (fieldName: string, value: string): string | undefined => {
    switch (fieldName) {
      case 'name':
        if (!value.trim()) return 'الاسم الكامل مطلوب';
        if (value.trim().length < 3) return 'الاسم يجب أن يكون 3 أحرف على الأقل';
        return undefined;
      case 'phoneNumber':
        if (!value.trim()) return undefined;
        if (!/^[0-9]{10,15}$/.test(value.replace(/\s/g, ''))) {
          return 'رقم الهاتف يجب أن يكون بين 10-15 رقماً';
        }
        return undefined;
      default:
        return undefined;
    }
  };

  // Password validation
  const validatePasswordField = (fieldName: string, value: string): string | undefined => {
    switch (fieldName) {
      case 'currentPassword':
        if (!value) return 'كلمة السر الحالية مطلوبة';
        return undefined;
      case 'newPassword':
        if (!value) return 'كلمة السر الجديدة مطلوبة';
        if (value.length < 6) return 'كلمة السر يجب أن تكون 6 أحرف على الأقل';
        if (!/(?=.*[a-z])/.test(value)) return 'يجب أن تحتوي على حرف صغير';
        if (!/(?=.*[A-Z])/.test(value)) return 'يجب أن تحتوي على حرف كبير';
        if (!/(?=.*[0-9])/.test(value)) return 'يجب أن تحتوي على رقم';
        if (value === currentPassword) return 'كلمة السر الجديدة يجب أن تكون مختلفة عن القديمة';
        return undefined;
      case 'confirmNewPassword':
        if (!value) return 'تأكيد كلمة السر مطلوب';
        if (value !== newPassword) return 'كلمة السر غير متطابقة';
        return undefined;
      default:
        return undefined;
    }
  };

  const handleProfileFieldChange = (fieldName: string, value: string) => {
    switch (fieldName) {
      case 'name': setName(value); break;
      case 'phoneNumber': setPhoneNumber(value); break;
    }
    setProfileSaved(false);
    if (profileTouched[fieldName]) {
      const error = validateProfileField(fieldName, value);
      setProfileErrors(prev => ({ ...prev, [fieldName]: error || '' }));
    }
  };

  const handlePasswordFieldChange = (fieldName: string, value: string) => {
    switch (fieldName) {
      case 'currentPassword': setCurrentPassword(value); break;
      case 'newPassword': setNewPassword(value); break;
      case 'confirmNewPassword': setConfirmNewPassword(value); break;
    }
    setPasswordSaved(false);
    if (passwordTouched[fieldName]) {
      const error = validatePasswordField(fieldName, value);
      setPasswordErrors(prev => ({ ...prev, [fieldName]: error || '' }));
    }
  };

  const handleProfileFieldBlur = (fieldName: string, value: string) => {
    setProfileTouched(prev => ({ ...prev, [fieldName]: true }));
    const error = validateProfileField(fieldName, value);
    setProfileErrors(prev => ({ ...prev, [fieldName]: error || '' }));
  };

  const handlePasswordFieldBlur = (fieldName: string, value: string) => {
    setPasswordTouched(prev => ({ ...prev, [fieldName]: true }));
    const error = validatePasswordField(fieldName, value);
    setPasswordErrors(prev => ({ ...prev, [fieldName]: error || '' }));
  };

  // Handle photo upload via R2
  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const validTypes = ['image/jpeg', 'image/png', 'image/jpg', 'image/webp'];
    if (!validTypes.includes(file.type)) {
      toast({ title: 'نوع ملف غير صالح', description: 'يرجى اختيار صورة بصيغة JPG أو PNG أو WEBP', variant: 'destructive' });
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      toast({ title: 'حجم الملف كبير جداً', description: 'يرجى اختيار صورة أصغر من 5 ميجابايت', variant: 'destructive' });
      return;
    }

    if (!auth?.currentUser || !firestore || !currentUser) {
      toast({ title: 'خطأ', description: 'لم يتم العثور على بيانات المستخدم', variant: 'destructive' });
      return;
    }

    setLoadingPhotoUpload(true);

    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('userId', currentUser.uid);

      const res = await apiFetch('/api/profile-upload', { method: 'POST', body: formData });
      const data = await res.json();

      if (!res.ok) throw new Error(data.error || 'فشل رفع الصورة');

      const downloadURL = data.url;

      // Update Firebase Auth profile
      await updateProfile(auth.currentUser, { photoURL: downloadURL });

      // Update Firestore document
      await updateDoc(doc(firestore, 'users', currentUser.uid), { photoURL: downloadURL });

      setPhotoURL(downloadURL);
      toast({ title: 'تم تحديث الصورة', description: 'تم رفع صورتك الشخصية بنجاح' });
    } catch (error: any) {
      console.error('Photo upload error:', error);
      toast({ title: 'فشل رفع الصورة', description: error.message || 'حدث خطأ أثناء رفع الصورة', variant: 'destructive' });
    } finally {
      setLoadingPhotoUpload(false);
      e.target.value = '';
    }
  };

  // Remove photo
  const handleRemovePhoto = async () => {
    if (!auth?.currentUser || !firestore || !currentUser) return;

    try {
      await updateProfile(auth.currentUser, { photoURL: '' });
      await updateDoc(doc(firestore, 'users', currentUser.uid), { photoURL: null });
      setPhotoURL('');
      toast({ title: 'تم حذف الصورة', description: 'تم إزالة صورتك الشخصية' });
    } catch {
      toast({ title: 'خطأ', description: 'فشل حذف الصورة', variant: 'destructive' });
    }
  };

  // Update profile
  const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();

    const errors: Record<string, string> = {};
    ['name', 'phoneNumber'].forEach(field => {
      const error = validateProfileField(field, field === 'name' ? name : phoneNumber);
      if (error) errors[field] = error;
    });

    setProfileErrors(errors);
    setProfileTouched({ name: true, phoneNumber: true });

    if (Object.keys(errors).length > 0) {
      toast({ title: 'خطأ في البيانات', description: 'يرجى تصحيح الأخطاء', variant: 'destructive' });
      return;
    }

    if (!auth?.currentUser || !firestore || !currentUser) {
      toast({ title: 'خطأ', description: 'لم يتم العثور على بيانات المستخدم', variant: 'destructive' });
      return;
    }

    setLoadingProfile(true);

    try {
      await updateProfile(auth.currentUser, {
        displayName: name.trim(),
        photoURL: photoURL.trim() || null,
      });

      await updateDoc(doc(firestore, 'users', currentUser.uid), {
        name: name.trim(),
        phoneNumber: phoneNumber.trim() || null,
        photoURL: photoURL.trim() || null,
      });

      setProfileSaved(true);
      toast({ title: 'تم الحفظ', description: 'تم تحديث بياناتك الشخصية بنجاح' });
    } catch {
      toast({ title: 'فشل التحديث', description: 'حدث خطأ أثناء تحديث الملف الشخصي', variant: 'destructive' });
    } finally {
      setLoadingProfile(false);
    }
  };

  // Update password
  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();

    const errors: Record<string, string> = {};
    ['currentPassword', 'newPassword', 'confirmNewPassword'].forEach(field => {
      const value = field === 'currentPassword' ? currentPassword : field === 'newPassword' ? newPassword : confirmNewPassword;
      const error = validatePasswordField(field, value);
      if (error) errors[field] = error;
    });

    setPasswordErrors(errors);
    setPasswordTouched({ currentPassword: true, newPassword: true, confirmNewPassword: true });

    if (Object.keys(errors).length > 0) {
      toast({ title: 'خطأ في البيانات', description: 'يرجى تصحيح الأخطاء', variant: 'destructive' });
      return;
    }

    if (!auth?.currentUser) {
      toast({ title: 'خطأ', description: 'لم يتم العثور على بيانات المستخدم', variant: 'destructive' });
      return;
    }

    setLoadingPassword(true);

    try {
      await updatePassword(auth.currentUser, newPassword);

      setPasswordSaved(true);
      toast({ title: 'تم تغيير كلمة السر', description: 'تم تحديث كلمة السر بنجاح' });

      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setPasswordTouched({});
      setPasswordErrors({});
    } catch (error: any) {
      let errorMessage = 'حدث خطأ أثناء تغيير كلمة السر';
      if (error.code === 'auth/requires-recent-login') {
        errorMessage = 'يجب تسجيل الدخول مرة أخرى لتغيير كلمة السر';
      } else if (error.code === 'auth/weak-password') {
        errorMessage = 'كلمة السر ضعيفة جداً';
      }
      toast({ title: 'فشل التحديث', description: errorMessage, variant: 'destructive' });
    } finally {
      setLoadingPassword(false);
    }
  };

  // Sign out
  const handleSignOut = async () => {
    if (!auth) return;
    setLoadingSignOut(true);
    try {
      const { Capacitor } = await import('@capacitor/core');
      if (Capacitor.isNativePlatform()) {
        try {
          const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
          await FirebaseAuthentication.signOut();
        } catch { /* non-fatal */ }
        try {
          const { clearCredentials } = await import('@/lib/native/auth-storage');
          await clearCredentials();
        } catch { /* non-fatal */ }
      }
      await signOut(auth);
      toast({ title: 'تم تسجيل الخروج', description: 'نراك قريباً!' });
      router.push('/login');
    } catch {
      toast({ title: 'خطأ', description: 'حدث خطأ أثناء تسجيل الخروج', variant: 'destructive' });
    } finally {
      setLoadingSignOut(false);
    }
  };

  // Password strength indicator
  const getPasswordStrength = (pw: string) => {
    if (!pw) return { score: 0, label: '', color: '' };
    let score = 0;
    if (pw.length >= 6) score++;
    if (pw.length >= 10) score++;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
    if (/[0-9]/.test(pw)) score++;
    if (/[^a-zA-Z0-9]/.test(pw)) score++;

    if (score <= 2) return { score, label: 'ضعيفة', color: 'bg-red-500' };
    if (score <= 3) return { score, label: 'متوسطة', color: 'bg-amber-500' };
    return { score, label: 'قوية', color: 'bg-emerald-500' };
  };

  if (userLoading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin text-emerald-600" />
          <p className="text-sm text-muted-foreground">جاري تحميل الملف الشخصي...</p>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Alert variant="destructive" className="max-w-md">
          <AlertDescription>لم يتم العثور على بيانات المستخدم</AlertDescription>
        </Alert>
      </div>
    );
  }

  const initials = currentUser.name
    ?.split(' ')
    .map((n: string) => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2) || 'U';

  const roleInfo = ROLE_LABELS[currentUser.role || ''] || { label: 'مستخدم', color: 'bg-gray-500/10 text-gray-600 border-gray-500/20' };
  const pwStrength = getPasswordStrength(newPassword);

  return (
    <div className="container max-w-3xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-6">
      {/* Hero Profile Card */}
      <Card className="overflow-hidden border-0 shadow-xl">
        {/* Gradient Banner */}
        <div className="h-28 sm:h-36 bg-gradient-to-l from-emerald-600 via-teal-600 to-cyan-600 relative">
          <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNDAiIGhlaWdodD0iNDAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGNpcmNsZSBjeD0iMjAiIGN5PSIyMCIgcj0iMSIgZmlsbD0icmdiYSgyNTUsMjU1LDI1NSwwLjEpIi8+PC9zdmc+')] opacity-50" />
        </div>

        <CardContent className="relative px-6 pb-6">
          {/* Avatar — overlapping the banner */}
          <div className="flex flex-col sm:flex-row items-center sm:items-end gap-4 -mt-16 sm:-mt-14">
            <div className="relative group">
              <Avatar className="w-28 h-28 sm:w-32 sm:h-32 border-4 border-white dark:border-slate-900 shadow-lg">
                <AvatarImage src={photoURL || undefined} className="object-cover" />
                <AvatarFallback className="text-3xl sm:text-4xl font-bold bg-gradient-to-br from-emerald-500 to-teal-600 text-white">
                  {initials}
                </AvatarFallback>
              </Avatar>

              {/* Upload overlay on hover */}
              <div
                className="absolute inset-0 rounded-full bg-black/50 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer border-4 border-transparent"
                onClick={() => fileInputRef.current?.click()}
              >
                {loadingPhotoUpload ? (
                  <Loader2 className="w-7 h-7 text-white animate-spin" />
                ) : (
                  <Camera className="w-7 h-7 text-white" />
                )}
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/jpg,image/webp"
                onChange={handlePhotoUpload}
                className="hidden"
                disabled={loadingPhotoUpload}
              />
            </div>

            <div className="flex-1 text-center sm:text-right sm:pb-1">
              <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
                {currentUser.name || 'مستخدم'}
              </h1>
              <p className="text-muted-foreground mt-0.5">{currentUser.email}</p>
              <div className="flex items-center gap-2 mt-2 justify-center sm:justify-start">
                <Badge variant="outline" className={`${roleInfo.color} border font-medium`}>
                  <Shield className="w-3 h-3 ml-1" />
                  {roleInfo.label}
                </Badge>
              </div>
            </div>

            {/* Photo actions */}
            <div className="flex gap-2 sm:pb-1">
              <Button
                variant="outline"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                disabled={loadingPhotoUpload}
                className="text-xs"
              >
                {loadingPhotoUpload ? <Loader2 className="w-3.5 h-3.5 ml-1 animate-spin" /> : <ImagePlus className="w-3.5 h-3.5 ml-1" />}
                {loadingPhotoUpload ? 'جارٍ الرفع...' : 'تغيير الصورة'}
              </Button>
              {photoURL && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleRemovePhoto}
                  className="text-xs text-red-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                >
                  <Trash2 className="w-3.5 h-3.5 ml-1" />
                  حذف
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Profile Information */}
      <Card>
        <CardHeader className="pb-4">
          <CardTitle className="flex items-center gap-2 text-lg">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
              <User className="w-4 h-4 text-emerald-600" />
            </div>
            المعلومات الشخصية
          </CardTitle>
          <CardDescription>تحديث بياناتك الأساسية</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleUpdateProfile} className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              {/* Name */}
              <div className="space-y-2">
                <Label htmlFor="name" className="text-sm font-medium">
                  الاسم الكامل <span className="text-red-500">*</span>
                </Label>
                <div className="relative">
                  <User className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <Input
                    id="name"
                    value={name}
                    onChange={(e) => handleProfileFieldChange('name', e.target.value)}
                    onBlur={(e) => handleProfileFieldBlur('name', e.target.value)}
                    disabled={loadingProfile}
                    className={`pr-10 ${profileErrors.name && profileTouched.name ? 'border-red-500 focus-visible:ring-red-500' : ''}`}
                  />
                </div>
                {profileErrors.name && profileTouched.name && (
                  <p className="text-xs text-red-500">{profileErrors.name}</p>
                )}
              </div>

              {/* Phone */}
              <div className="space-y-2">
                <Label htmlFor="phoneNumber" className="text-sm font-medium">رقم الهاتف</Label>
                <div className="relative">
                  <Phone className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <Input
                    id="phoneNumber"
                    type="tel"
                    dir="ltr"
                    placeholder="01234567890"
                    value={phoneNumber}
                    onChange={(e) => handleProfileFieldChange('phoneNumber', e.target.value)}
                    onBlur={(e) => handleProfileFieldBlur('phoneNumber', e.target.value)}
                    disabled={loadingProfile}
                    className={`pr-10 text-left ${profileErrors.phoneNumber && profileTouched.phoneNumber ? 'border-red-500 focus-visible:ring-red-500' : ''}`}
                  />
                </div>
                {profileErrors.phoneNumber && profileTouched.phoneNumber && (
                  <p className="text-xs text-red-500">{profileErrors.phoneNumber}</p>
                )}
              </div>
            </div>

            {/* Email (Read-only) */}
            <div className="space-y-2">
              <Label htmlFor="email" className="text-sm font-medium">البريد الإلكتروني</Label>
              <div className="relative">
                <Mail className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                  id="email"
                  type="email"
                  value={currentUser.email}
                  disabled
                  className="pr-10 bg-muted/50 cursor-not-allowed text-muted-foreground"
                />
              </div>
              <p className="text-xs text-muted-foreground">لا يمكن تغيير البريد الإلكتروني</p>
            </div>

            <Button
              type="submit"
              disabled={loadingProfile}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              {loadingProfile ? (
                <><Loader2 className="ml-2 h-4 w-4 animate-spin" />جارٍ الحفظ...</>
              ) : profileSaved ? (
                <><CheckCircle2 className="ml-2 h-4 w-4" />تم الحفظ</>
              ) : (
                <><Save className="ml-2 h-4 w-4" />حفظ التغييرات</>
              )}
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Notification Settings */}
      <NotificationSettings />

      {/* Change Password */}
      <Card>
        <CardHeader className="pb-4">
          <CardTitle className="flex items-center gap-2 text-lg">
            <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
              <Lock className="w-4 h-4 text-amber-600" />
            </div>
            تغيير كلمة السر
          </CardTitle>
          <CardDescription>تحديث كلمة السر الخاصة بحسابك</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleUpdatePassword} className="space-y-5">
            {/* Current Password */}
            <div className="space-y-2">
              <Label htmlFor="currentPassword" className="text-sm font-medium">
                كلمة السر الحالية <span className="text-red-500">*</span>
              </Label>
              <div className="relative">
                <Input
                  id="currentPassword"
                  type={showCurrentPassword ? 'text' : 'password'}
                  placeholder="••••••••"
                  value={currentPassword}
                  onChange={(e) => handlePasswordFieldChange('currentPassword', e.target.value)}
                  onBlur={(e) => handlePasswordFieldBlur('currentPassword', e.target.value)}
                  disabled={loadingPassword}
                  className={`pl-10 ${passwordErrors.currentPassword && passwordTouched.currentPassword ? 'border-red-500' : ''}`}
                />
                <button
                  type="button"
                  onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                >
                  {showCurrentPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {passwordErrors.currentPassword && passwordTouched.currentPassword && (
                <p className="text-xs text-red-500">{passwordErrors.currentPassword}</p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              {/* New Password */}
              <div className="space-y-2">
                <Label htmlFor="newPassword" className="text-sm font-medium">
                  كلمة السر الجديدة <span className="text-red-500">*</span>
                </Label>
                <div className="relative">
                  <Input
                    id="newPassword"
                    type={showNewPassword ? 'text' : 'password'}
                    placeholder="••••••••"
                    value={newPassword}
                    onChange={(e) => handlePasswordFieldChange('newPassword', e.target.value)}
                    onBlur={(e) => handlePasswordFieldBlur('newPassword', e.target.value)}
                    disabled={loadingPassword}
                    className={`pl-10 ${passwordErrors.newPassword && passwordTouched.newPassword ? 'border-red-500' : ''}`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword(!showNewPassword)}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {passwordErrors.newPassword && passwordTouched.newPassword && (
                  <p className="text-xs text-red-500">{passwordErrors.newPassword}</p>
                )}
                {/* Strength indicator */}
                {newPassword && (
                  <div className="space-y-1.5">
                    <div className="flex gap-1">
                      {[1, 2, 3, 4, 5].map(i => (
                        <div key={i} className={`h-1 flex-1 rounded-full transition-colors ${i <= pwStrength.score ? pwStrength.color : 'bg-muted'}`} />
                      ))}
                    </div>
                    <p className={`text-xs ${pwStrength.score <= 2 ? 'text-red-500' : pwStrength.score <= 3 ? 'text-amber-500' : 'text-emerald-500'}`}>
                      قوة كلمة السر: {pwStrength.label}
                    </p>
                  </div>
                )}
              </div>

              {/* Confirm New Password */}
              <div className="space-y-2">
                <Label htmlFor="confirmNewPassword" className="text-sm font-medium">
                  تأكيد كلمة السر الجديدة <span className="text-red-500">*</span>
                </Label>
                <div className="relative">
                  <Input
                    id="confirmNewPassword"
                    type={showConfirmPassword ? 'text' : 'password'}
                    placeholder="••••••••"
                    value={confirmNewPassword}
                    onChange={(e) => handlePasswordFieldChange('confirmNewPassword', e.target.value)}
                    onBlur={(e) => handlePasswordFieldBlur('confirmNewPassword', e.target.value)}
                    disabled={loadingPassword}
                    className={`pl-10 ${passwordErrors.confirmNewPassword && passwordTouched.confirmNewPassword ? 'border-red-500' : ''}`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {passwordErrors.confirmNewPassword && passwordTouched.confirmNewPassword && (
                  <p className="text-xs text-red-500">{passwordErrors.confirmNewPassword}</p>
                )}
              </div>
            </div>

            <Button
              type="submit"
              disabled={loadingPassword}
              variant="outline"
              className="border-amber-500/30 text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/30"
            >
              {loadingPassword ? (
                <><Loader2 className="ml-2 h-4 w-4 animate-spin" />جارٍ التحديث...</>
              ) : passwordSaved ? (
                <><CheckCircle2 className="ml-2 h-4 w-4" />تم التغيير</>
              ) : (
                <><Lock className="ml-2 h-4 w-4" />تغيير كلمة السر</>
              )}
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Sign Out */}
      <div className="flex justify-center pt-2 pb-8">
        <Button
          variant="ghost"
          onClick={handleSignOut}
          disabled={loadingSignOut}
          className="text-red-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
        >
          {loadingSignOut ? (
            <><Loader2 className="ml-2 h-4 w-4 animate-spin" />جارٍ تسجيل الخروج...</>
          ) : (
            <><LogOut className="ml-2 h-4 w-4" />تسجيل الخروج</>
          )}
        </Button>
      </div>
    </div>
  );
}

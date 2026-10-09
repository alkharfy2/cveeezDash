import { Section } from '@/components/ds';
export function Unauthorized() {
  return <Section title="غير مصرح"><p role="alert">ليس لديك صلاحية للوصول إلى هذه الصفحة</p></Section>;
}

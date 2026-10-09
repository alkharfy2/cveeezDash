"use client"
import { ChevronDown, LogOut, Settings, Search } from "lucide-react";
import { Button } from "../ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "../ui/avatar";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuItem } from "../ui/dropdown-menu";
import { useUser, useFirebaseApp } from "@/firebase";
import { getAuth, signOut } from "firebase/auth";
import { useRouter } from "next/navigation";
import NotificationsDropdown from "./notifications-dropdown";
import ThemeToggle from "../common/ThemeToggle";
import LanguageToggle from "../common/LanguageToggle";
import { useLanguage } from "@/contexts/LanguageContext";
import { SidebarTrigger } from "../ui/sidebar";


export default function DashboardHeader() {
    const { user } = useUser();
    const app = useFirebaseApp();
    const auth = getAuth(app);
    const router = useRouter();
    const { t } = useLanguage();

    const handleLogout = async () => {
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
        router.push('/login');
    };

    const handleSettings = () => {
        router.push('/dashboard/profile');
    };

    return (
        <header className="sticky top-0 z-40 flex h-16 items-center gap-2 sm:gap-3 md:gap-4 border-b border-slate-200 dark:border-slate-800/80 bg-white dark:bg-[#111C33] px-3 sm:px-4 md:px-6">
            <SidebarTrigger className="md:hidden h-9 w-9 flex items-center justify-center" />
            <div className="flex-1 min-w-0">
                <div className="relative hidden md:block w-64 max-w-full">
                    <Search aria-hidden="true" className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input type="search" readOnly aria-label={t('common.search')} placeholder={t('common.search')} className="w-full rounded-full bg-slate-100 dark:bg-[#0F172A] border border-transparent dark:border-slate-700 py-2 ps-10 pe-4 text-sm dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-primary/50" />
                </div>
            </div>
            <div className="flex items-center gap-1.5 sm:gap-2 md:gap-4">
                <LanguageToggle />
                <ThemeToggle />
                <NotificationsDropdown />
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button variant="ghost" className="relative rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 h-9 w-9 sm:h-10 sm:w-auto flex items-center gap-2 px-2 sm:px-3">
                             <Avatar className="h-7 w-7 sm:h-8 sm:w-8 border border-primary/20">
                                <AvatarImage src={user?.photoURL || undefined} alt={user?.displayName || ''} data-ai-hint="person" />
                                <AvatarFallback className="bg-primary/10 text-primary font-bold text-xs sm:text-sm">{user?.displayName?.charAt(0) || user?.email?.charAt(0)}</AvatarFallback>
                            </Avatar>
                            <span className="hidden md:inline text-sm truncate max-w-[120px]">{user?.displayName || user?.email}</span>
                            <ChevronDown className="h-4 w-4 hidden md:inline"/>
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="w-56" align="end">
                        <DropdownMenuLabel>{t('common.welcome')}</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={handleSettings}>
                            <Settings className="mr-2 h-4 w-4" />
                            <span>{t('nav.settings')}</span>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={handleLogout}>
                            <LogOut className="mr-2 h-4 w-4" />
                            <span>{t('nav.logout')}</span>
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
        </header>
    )
}

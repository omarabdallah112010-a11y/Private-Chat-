
/**
 * Private Chat - Theme Manager
 * مسؤول عن الوضع النهاري والليلي وحفظ اختيار المستخدم.
 */

document.addEventListener("DOMContentLoaded", () => {
    const themeToggle = document.querySelector("#theme-toggle");
    const body = document.body;

    const STORAGE_KEY = "private-chat-theme";

    /**
     * تحديد المظهر المحفوظ أو استخدام الوضع النهاري افتراضيًا.
     */
    function getSavedTheme() {
        try {
            const savedTheme = localStorage.getItem(STORAGE_KEY);

            return savedTheme === "dark" || savedTheme === "light"
                ? savedTheme
                : "light";
        } catch (error) {
            return "light";
        }
    }

    /**
     * تطبيق المظهر على الصفحة.
     */
    function applyTheme(theme) {
        body.dataset.theme = theme;
        document.documentElement.dataset.theme = theme;

        if (!themeToggle) return;

        const isDark = theme === "dark";

        // The button keeps its icon markup; the stylesheet swaps the moon/sun
        // glyph, so the label and accessible name stay intact.
        themeToggle.setAttribute(
            "aria-label",
            isDark ? "تفعيل الوضع النهاري" : "تفعيل الوضع الليلي"
        );

        themeToggle.setAttribute("aria-pressed", String(isDark));
    }

    /**
     * حفظ اختيار المستخدم.
     */
    function saveTheme(theme) {
        try {
            localStorage.setItem(STORAGE_KEY, theme);
        } catch (error) {
            console.warn("Theme preference could not be saved.");
        }
    }

    applyTheme(getSavedTheme());

    if (themeToggle) {
        themeToggle.addEventListener("click", () => {
            const currentTheme = body.dataset.theme || document.documentElement.dataset.theme;
            const newTheme = currentTheme === "dark" ? "light" : "dark";

            applyTheme(newTheme);
            saveTheme(newTheme);
        });
    }
});

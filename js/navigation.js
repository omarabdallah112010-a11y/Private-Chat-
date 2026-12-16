
/**
 * Private Chat - Navigation Manager
 * إدارة القائمة الرئيسية والتنقل بين الصفحات.
 */

document.addEventListener("DOMContentLoaded", () => {
    const menuToggle = document.querySelector("#menu-toggle");
    const navMenu = document.querySelector("#nav-menu");

    if (!menuToggle || !navMenu) return;

    /**
     * فتح أو إغلاق القائمة.
     */
    function setMenuState(isOpen) {
        navMenu.classList.toggle("active", isOpen);

        menuToggle.setAttribute(
            "aria-expanded",
            String(isOpen)
        );

        menuToggle.setAttribute(
            "aria-label",
            isOpen ? "إغلاق القائمة" : "فتح القائمة"
        );
    }

    menuToggle.addEventListener("click", () => {
        const isOpen = navMenu.classList.contains("active");

        setMenuState(!isOpen);
    });

    /**
     * إغلاق القائمة بعد اختيار صفحة.
     */
    navMenu.querySelectorAll("a").forEach(link => {
        link.addEventListener("click", () => {
            setMenuState(false);
        });
    });

    /**
     * إغلاق القائمة بزر Escape.
     */
    document.addEventListener("keydown", event => {
        if (event.key === "Escape") {
            setMenuState(false);
        }
    });

    /**
     * إغلاق القائمة عند الضغط خارجها.
     */
    document.addEventListener("click", event => {
        const clickedInsideMenu = navMenu.contains(event.target);
        const clickedToggle = menuToggle.contains(event.target);

        if (!clickedInsideMenu && !clickedToggle) {
            setMenuState(false);
        }
    });
});


/**
 * Private Chat - Animation Manager
 * إضافة حركات ظهور ناعمة للعناصر أثناء التمرير.
 */

document.addEventListener("DOMContentLoaded", () => {
    const animatedElements = document.querySelectorAll(
        ".feature, .feature-card, .terms-card, " +
        ".faq-item, .privacy-card, .about-card, " +
        ".about-block, .download-content, .download-visual"
    );

    // احترام إعدادات تقليل الحركة.
    const prefersReducedMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)"
    ).matches;

    if (prefersReducedMotion) return;

    // إضافة فئة الحركة للعناصر.
    animatedElements.forEach(element => {
        element.classList.add("pc-reveal");
    });

    // إظهار العناصر إذا لم يدعم المتصفح المراقبة.
    if (!("IntersectionObserver" in window)) {
        animatedElements.forEach(element => {
            element.classList.add("pc-visible");
        });

        return;
    }

    const observer = new IntersectionObserver(
        (entries, currentObserver) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    entry.target.classList.add("pc-visible");
                    currentObserver.unobserve(entry.target);
                }
            });
        },
        {
            threshold: 0.12,
            rootMargin: "0px 0px -35px 0px"
        }
    );

    animatedElements.forEach(element => {
        observer.observe(element);
    });
});

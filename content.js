function getVideoInfo() {
    const video = document.querySelector("video");

    if (!video)
        return null;

    return {
        title: document.title,
        url: location.href,
        currentTime: video.currentTime,
        duration: video.duration
    };
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {

    if (request.action === "getVideoInfo") {
        sendResponse(getVideoInfo());
    }

    if (request.action === "resumeVideo") {

        const video = document.querySelector("video");

        if (video) {
            video.currentTime = request.time;
        }

        sendResponse(true);
    }

    return true;
});
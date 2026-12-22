// Shared with gahingwoo/maskrom-studio, from commit 0b0d40bbb7a6c50ebbdbb9cf4a9db41c34eb6a03, src/helper/windows/rockusb-helper.cpp; compared by scripts/check-shared.mjs.
// Maskrom Studio's USB helper for Windows: carries single requests from the
// app to a Rockchip board (rockusb-core.h, with the sources it comes from).
// SPDX-License-Identifier: GPL-2.0
//
// It takes no arguments and starts nothing. Requests come on stdin and
// answers go to stdout, each with its length in front (src/rockusb/frames.ts).
// It ends when stdin closes, so it cannot outlive the app, and when a
// transfer that timed out cannot be cancelled.

#include "rockusb-core.h"

static HANDLE g_in, g_out;
static HANDLE g_request, g_taken; // events: a request is there; it was taken
static Bytes g_frame;

static bool WriteAll(const BYTE *p, size_t n)
{
	while (n > 0) {
		DWORD done = 0;
		if (!WriteFile(g_out, p, (DWORD)n, &done, NULL)) return false;
		p += done; n -= done;
	}
	return true;
}

static void Answer(const Bytes &payload)
{
	Bytes f;
	f.reserve(payload.size() + 4);
	PutLe32(f, (DWORD)payload.size());
	f.insert(f.end(), payload.begin(), payload.end());
	if (!WriteAll(&f[0], f.size())) End(EXIT_FRONT_CLOSED);
}

static DWORD WINAPI WorkThread(void *)
{
	// A PC that goes to sleep in the middle of a write leaves a board that does not start. Ends with this thread.
	SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
	for (;;) {
		WaitForSingleObject(g_request, INFINITE);
		Bytes f;
		f.swap(g_frame);
		SetEvent(g_taken);
		Handle(f);
	}
}

static bool ReadAll(BYTE *p, DWORD n)
{
	while (n > 0) {
		DWORD got = 0;
		if (!ReadFile(g_in, p, n, &got, NULL) || got == 0) return false;
		p += got; n -= got;
	}
	return true;
}

int main(int argc, char **)
{
	g_in = GetStdHandle(STD_INPUT_HANDLE);
	g_out = GetStdHandle(STD_OUTPUT_HANDLE);
	g_answer = Answer;
	if (argc > 1 || GetFileType(g_in) != FILE_TYPE_PIPE) {
		fprintf(stderr, "%s: part of Maskrom Studio; it takes no arguments and is started by the app.\n", kHello);
		return EXIT_ARGUMENTS;
	}
	g_request = CreateEventA(NULL, FALSE, FALSE, NULL);
	g_taken = CreateEventA(NULL, FALSE, TRUE, NULL);
	if (!g_request || !g_taken || !CreateThread(NULL, 0, WorkThread, NULL, 0, NULL)) return EXIT_PROTOCOL;
	// This thread only reads, so a closed stdin is seen during a transfer too.
	for (;;) {
		BYTE h[4];
		if (!ReadAll(h, 4)) break;
		DWORD n = Le32(h);
		if (n < 1 || n > kMaxFrame) { CancelAll(); Sleep(200); End(EXIT_PROTOCOL); }
		Bytes f(n);
		if (!ReadAll(&f[0], n)) break;
		WaitForSingleObject(g_taken, INFINITE);
		g_frame.swap(f);
		SetEvent(g_request);
	}
	// The app is gone or is done: stop what runs, give the driver a moment, end.
	CancelAll();
	Sleep(200);
	End(EXIT_FRONT_CLOSED);
	return 0;
}

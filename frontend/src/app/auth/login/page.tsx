'use client';
import { useRef, useState } from 'react';
import { useFormik } from 'formik';
import * as Yup from 'yup';
import {
  ChatBubbleLeftRightIcon,
  CheckCircleIcon,
  CheckIcon,
  ClipboardDocumentListIcon,
  EnvelopeIcon,
  EyeIcon,
  EyeSlashIcon,
  LockClosedIcon,
} from '@heroicons/react/24/outline';
import { ApiError } from '../../lib/api';
import { signIn } from '../../lib/web-session';

// Validation schema
const LoginSchema = Yup.object().shape({
  email: Yup.string()
    .email('Enter a valid email.')
    .max(254, 'Your email must not be greater than 255 characters long.')
    .required('Email is required.'),
  password: Yup.string()
    .max(1024, 'Password is too long.')
    .required('Password is required.'),
});

const Login = () => {
  const [showPassword, setShowPassword] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  const formik = useFormik({
    initialValues: { email: '', password: '' },
    validationSchema: LoginSchema,
    onSubmit: async (values, { setFieldError }) => {
      if (signedIn) return;
      try {
        await signIn(values);
        setSignedIn(true);
      } catch (error) {
        setFieldError(
          'password',
          error instanceof ApiError && (error.status === 401 || error.status === 400)
            ? 'Invalid email or password.'
            : 'Unable to sign in. Please try again.',
        );
      }
    },
  });
  const loggingIn = formik.isSubmitting || signedIn;

  return (
    <main className="grid min-h-dvh grid-rows-[auto_1fr] bg-[var(--surface-strong)] lg:grid-cols-[1.08fr_1fr] lg:grid-rows-1">
      <section
        aria-labelledby="login-hero-title"
        className="relative isolate flex min-w-0 flex-col justify-center bg-[var(--brand-deep)] px-5 py-6 text-white max-[359px]:p-4 sm:px-10 sm:py-8 lg:px-12 xl:px-16"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_95%_85%,#146b52_0%,transparent_52%),radial-gradient(ellipse_at_0%_0%,#134e40_0%,transparent_60%)]"
        />

        <div className="w-full max-w-2xl">
          <h1
            id="login-hero-title"
            className="text-[clamp(1.25rem,0.9rem+2vw,2.375rem)] leading-[1.08] font-bold tracking-[-0.045em] lg:max-w-[16ch] lg:text-[clamp(2.5rem,4.6vw,4.25rem)]"
          >
            WhatsApp-Powered Task Management System
          </h1>
          <p className="mt-3 max-w-md text-base leading-snug font-semibold text-emerald-100 max-[359px]:mt-2 max-[359px]:text-sm lg:mt-6 lg:text-xl">
            Manage Tasks, Track Progress &amp; Stay Connected — All Through WhatsApp.
          </p>
          <p className="mt-2 max-w-md text-base leading-snug text-emerald-100/80 max-[359px]:text-sm lg:mt-4 lg:max-w-sm lg:leading-relaxed">
            Simplify task assignments, monitor employee progress, and receive automated daily
            updates.
          </p>

          <div
            aria-hidden="true"
            className="relative mt-8 hidden h-52 w-full max-w-md items-center px-6 lg:[@media(min-height:720px)]:flex"
          >
            <div className="absolute inset-0 rounded-3xl border border-emerald-200/15 bg-emerald-100/5 bg-[radial-gradient(circle_at_center,rgba(167,243,208,0.24)_1px,transparent_1px)] bg-[length:16px_16px]" />
            <div className="relative w-[78%] rounded-2xl border border-emerald-200/25 bg-emerald-950/90 p-4 shadow-xl">
              <div className="flex items-center gap-3 border-b border-emerald-200/15 pb-3">
                <ClipboardDocumentListIcon className="size-5 shrink-0 text-emerald-200" />
                <div className="h-2 w-24 rounded-full bg-emerald-100/55" />
              </div>
              <div className="mt-3 space-y-2">
                <div className="flex items-center gap-3 rounded-lg bg-white/10 p-2">
                  <CheckCircleIcon className="size-5 shrink-0 text-emerald-300" />
                  <div className="h-1.5 w-28 rounded-full bg-emerald-100/35" />
                </div>
                <div className="flex items-center gap-3 rounded-lg bg-white/10 p-2">
                  <div className="size-4 shrink-0 rounded-full border border-emerald-200/60" />
                  <div className="h-1.5 w-20 rounded-full bg-emerald-100/35" />
                </div>
              </div>
            </div>
            <div className="absolute right-4 bottom-5 flex items-center gap-3 rounded-2xl rounded-br-sm border border-white/70 bg-emerald-100 p-3 shadow-xl xl:right-5">
              <ChatBubbleLeftRightIcon className="size-8 shrink-0 rounded-lg bg-emerald-700 p-1.5 text-white" />
              <div className="space-y-1.5">
                <div className="h-1.5 w-14 rounded-full bg-emerald-800/60 xl:w-20" />
                <div className="h-1.5 w-9 rounded-full bg-emerald-800/30 xl:w-12" />
              </div>
              <CheckIcon className="size-4 shrink-0 text-emerald-700" />
            </div>
          </div>
        </div>
      </section>

      <section
        aria-labelledby="login-form-title"
        className="flex min-w-0 flex-col justify-center bg-[var(--bg)] px-5 py-5 max-[359px]:px-4 max-[359px]:py-3 sm:px-10 sm:py-7 lg:px-12"
      >
        <div className="mx-auto w-full max-w-md">
          <div className="rounded-3xl border border-[var(--line)] bg-[var(--surface-strong)] p-5 shadow-[var(--shadow)] max-[359px]:p-4 lg:p-8">
            <div className="mb-4 flex items-center gap-3 lg:mb-6">
              <div
                aria-hidden="true"
                className="grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-800 max-[359px]:hidden lg:size-12"
              >
                <LockClosedIcon className="size-5 lg:size-6" />
              </div>
              <h2
                id="login-form-title"
                className="text-xl leading-tight font-bold tracking-tight text-[var(--text)] lg:text-2xl"
              >
                Log into your Account
              </h2>
            </div>

            <form
              onSubmit={formik.handleSubmit}
              noValidate
              aria-busy={loggingIn}
              className="space-y-4 lg:space-y-5"
            >
              <div>
                <label
                  htmlFor="login-email"
                  className="mb-2 block text-sm font-semibold text-[var(--text)]"
                >
                  Email{' '}
                  <span aria-hidden="true" className="text-[var(--danger)]">
                    *
                  </span>
                </label>
                <div className="relative">
                  <EnvelopeIcon
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-3.5 my-auto size-5 text-[var(--muted)]"
                  />
                  <input
                    id="login-email"
                    type="email"
                    name="email"
                    placeholder="Enter Email"
                    autoComplete="username"
                    aria-required="true"
                    aria-invalid={Boolean(formik.touched.email && formik.errors.email)}
                    aria-describedby={
                      formik.touched.email && formik.errors.email ? 'login-email-error' : undefined
                    }
                    value={formik.values.email}
                    onChange={formik.handleChange}
                    onBlur={formik.handleBlur}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        passwordRef.current?.focus();
                      }
                    }}
                    className="workspace-field h-12 w-full rounded-xl border pr-3.5 pl-11 text-[var(--text)] placeholder:text-[var(--muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                  />
                </div>
                {formik.touched.email && formik.errors.email && (
                  <p id="login-email-error" role="alert" className="mt-2 text-sm text-red-800">
                    {formik.errors.email}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="mb-2 block text-sm font-semibold text-[var(--text)]"
                >
                  Password{' '}
                  <span aria-hidden="true" className="text-[var(--danger)]">
                    *
                  </span>
                </label>
                <div className="relative">
                  <LockClosedIcon
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-3.5 my-auto size-5 text-[var(--muted)]"
                  />
                  <input
                    id="login-password"
                    ref={passwordRef}
                    type={showPassword ? 'text' : 'password'}
                    name="password"
                    placeholder="Enter Password"
                    autoComplete="current-password"
                    aria-required="true"
                    aria-invalid={Boolean(formik.touched.password && formik.errors.password)}
                    aria-describedby={
                      formik.touched.password && formik.errors.password
                        ? 'login-password-error'
                        : undefined
                    }
                    value={formik.values.password}
                    onChange={formik.handleChange}
                    onBlur={formik.handleBlur}
                    className="workspace-field h-12 w-full rounded-xl border pr-14 pl-11 text-[var(--text)] placeholder:text-[var(--muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    aria-controls="login-password"
                    className="absolute inset-y-0 right-0.5 my-auto grid size-11 place-items-center rounded-lg text-[var(--muted)] hover:bg-emerald-50 hover:text-emerald-900 focus-visible:outline-2 focus-visible:outline-emerald-700"
                  >
                    {showPassword ? (
                      <EyeSlashIcon aria-hidden="true" className="size-5" />
                    ) : (
                      <EyeIcon aria-hidden="true" className="size-5" />
                    )}
                  </button>
                </div>
                {formik.touched.password && formik.errors.password && (
                  <p id="login-password-error" role="alert" className="mt-2 text-sm text-red-800">
                    {formik.errors.password}
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={loggingIn}
                className="flex min-h-12 w-full items-center justify-center rounded-xl bg-emerald-800 px-5 py-3 font-semibold text-white transition-colors hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 disabled:cursor-not-allowed disabled:opacity-65 motion-reduce:transition-none"
              >
                {loggingIn ? 'Logging in…' : 'Log In'}
              </button>
            </form>
          </div>

          <footer className="mt-3 text-center text-xs leading-relaxed text-[var(--muted)] max-[359px]:mt-2 lg:mt-5">
            © All Rights Reserved
          </footer>
        </div>
      </section>
    </main>
  );
};

export default Login;

import 'package:flutter/widgets.dart';

void hideKeyboard(BuildContext context) {
  if (View.of(context).viewInsets.bottom > 0) {
    FocusManager.instance.primaryFocus?.unfocus();
  }
}

void hideKeyboardOnDrag(BuildContext context, ScrollNotification n) {
  if (n is ScrollUpdateNotification && n.dragDetails != null) {
    hideKeyboard(context);
  }
}
